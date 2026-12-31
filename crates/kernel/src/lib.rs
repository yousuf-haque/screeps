use std::cmp::Reverse;
use std::collections::BinaryHeap;
use wasm_bindgen::prelude::*;

/// Standard Screeps room width/height in tiles.
pub const ROOM_SIZE: usize = 50;
/// Total tiles in a 50x50 room grid (`y * 50 + x`).
pub const GRID_LEN: usize = ROOM_SIZE * ROOM_SIZE;
/// Bitmask for impassable wall tiles in `RoomTerrain.getRawBuffer()`.
pub const TERRAIN_MASK_WALL: u8 = 1;
/// Bitmask for high-fatigue swamp tiles in `RoomTerrain.getRawBuffer()`.
pub const TERRAIN_MASK_SWAMP: u8 = 2;
/// Sentinel distance for walls and unreachable tiles.
pub const UNREACHABLE: u8 = 255;

const NEIGHBORS: [(isize, isize); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
];

#[inline]
fn is_wall(terrain: &[u8], idx: usize) -> bool {
    (terrain[idx] & TERRAIN_MASK_WALL) != 0
}

/// Computes unweighted 8-connected (Chebyshev) shortest-path distances across a 50x50 room
/// from one or more seed coordinates using Breadth-First Search (BFS).
///
/// - `terrain`: 2,500-byte row-major buffer matching `RoomTerrain.getRawBuffer()` (`y * 50 + x`).
/// - `seeds_xy`: packed `[x0, y0, x1, y1, ...]` coordinates initialized at distance `0`.
///   Seeds expand into adjacent walkable tiles even if the seed tile itself is non-walkable.
/// - Returns a 2,500-byte distance grid (`255` = wall or unreachable, distances capped at `254`).
#[wasm_bindgen]
pub fn bfs_distances(terrain: &[u8], seeds_xy: &[u8]) -> Vec<u8> {
    let mut dist = vec![UNREACHABLE; GRID_LEN];
    if terrain.len() != GRID_LEN {
        return dist;
    }

    // Fixed-capacity queue on the stack: every tile is enqueued at most once, so `tail <= 2500`.
    let mut queue = [0u16; GRID_LEN];
    let mut head = 0usize;
    let mut tail = 0usize;

    for pair in seeds_xy.chunks_exact(2) {
        let x = pair[0] as usize;
        let y = pair[1] as usize;
        if x >= ROOM_SIZE || y >= ROOM_SIZE {
            continue;
        }
        let idx = y * ROOM_SIZE + x;
        if dist[idx] == UNREACHABLE {
            dist[idx] = 0;
            queue[tail] = idx as u16;
            tail += 1;
        }
    }

    while head < tail {
        let cur = queue[head] as usize;
        head += 1;

        let cur_dist = dist[cur];
        if cur_dist >= UNREACHABLE - 1 {
            continue;
        }
        let next_dist = cur_dist + 1;
        let cx = (cur % ROOM_SIZE) as isize;
        let cy = (cur / ROOM_SIZE) as isize;

        for (dx, dy) in NEIGHBORS {
            let nx = cx + dx;
            let ny = cy + dy;
            if nx < 0 || ny < 0 || nx >= ROOM_SIZE as isize || ny >= ROOM_SIZE as isize {
                continue;
            }
            let nidx = (ny as usize) * ROOM_SIZE + (nx as usize);
            if dist[nidx] == UNREACHABLE && !is_wall(terrain, nidx) {
                dist[nidx] = next_dist;
                queue[tail] = nidx as u16;
                tail += 1;
            }
        }
    }

    dist
}

/// Counts walkable (non-wall) tiles among the 8 Chebyshev neighbors of `(x, y)`.
///
/// For a `Source`, this is the physical upper bound on concurrent harvesting creeps.
#[wasm_bindgen]
pub fn count_open_neighbors(terrain: &[u8], x: u8, y: u8) -> u8 {
    if terrain.len() != GRID_LEN || (x as usize) >= ROOM_SIZE || (y as usize) >= ROOM_SIZE {
        return 0;
    }

    let cx = x as isize;
    let cy = y as isize;
    let mut count = 0u8;

    for (dx, dy) in NEIGHBORS {
        let nx = cx + dx;
        let ny = cy + dy;
        if nx < 0 || ny < 0 || nx >= ROOM_SIZE as isize || ny >= ROOM_SIZE as isize {
            continue;
        }
        let nidx = (ny as usize) * ROOM_SIZE + (nx as usize);
        if !is_wall(terrain, nidx) {
            count += 1;
        }
    }

    count
}

/// Computes the exact 2D Chebyshev Distance Transform over a 50x50 room using two-pass
/// `O(N)` Dynamic Programming.
///
/// Every wall and outer border tile (`x == 0 || y == 0 || x == 49 || y == 49`) has value `0`.
/// Every interior walkable tile gets its Chebyshev distance to the nearest wall/border, so a
/// tile with value `k` is the center of an unobstructed `(2k - 1) x (2k - 1)` buildable square.
#[wasm_bindgen]
pub fn distance_transform(terrain: &[u8]) -> Vec<u8> {
    let mut dt = vec![0u8; GRID_LEN];
    if terrain.len() != GRID_LEN {
        return dt;
    }

    // Pass 1 (top-left -> bottom-right): propagate constraints from W, NW, N, NE.
    for y in 1..ROOM_SIZE - 1 {
        for x in 1..ROOM_SIZE - 1 {
            let idx = y * ROOM_SIZE + x;
            if is_wall(terrain, idx) {
                continue;
            }
            let min_prev = dt[idx - 1]
                .min(dt[idx - ROOM_SIZE - 1])
                .min(dt[idx - ROOM_SIZE])
                .min(dt[idx - ROOM_SIZE + 1]);
            dt[idx] = min_prev.saturating_add(1);
        }
    }

    // Pass 2 (bottom-right -> top-left): propagate constraints from E, SE, S, SW.
    for y in (1..ROOM_SIZE - 1).rev() {
        for x in (1..ROOM_SIZE - 1).rev() {
            let idx = y * ROOM_SIZE + x;
            if dt[idx] == 0 {
                continue;
            }
            let min_next = dt[idx + 1]
                .min(dt[idx + ROOM_SIZE + 1])
                .min(dt[idx + ROOM_SIZE])
                .min(dt[idx + ROOM_SIZE - 1]);
            dt[idx] = dt[idx].min(min_next.saturating_add(1));
        }
    }

    dt
}

/// Computes a minimum-cost 8-connected path between `(start_x, start_y)` and `(goal_x, goal_y)`
/// using Weighted Dijkstra with a binary min-heap.
///
/// Tile movement costs:
/// - Existing / already-planned road (`road_mask[idx] != 0`): `1` (encourages shared trunk highways)
/// - Plain (`terrain[idx] == 0`): `2`
/// - Swamp (`terrain[idx] & 2 != 0`): `10` (5x fatigue penalty)
/// - Wall or outer room border: impassable
///
/// Returns packed `[x0, y0, x1, y1, ...]` from start to goal (empty if unreachable).
#[wasm_bindgen]
pub fn weighted_shortest_path(
    terrain: &[u8],
    road_mask: &[u8],
    start_x: u8,
    start_y: u8,
    goal_x: u8,
    goal_y: u8,
) -> Vec<u8> {
    if terrain.len() != GRID_LEN || road_mask.len() != GRID_LEN {
        return Vec::new();
    }
    let (sx, sy, gx, gy) = (
        start_x as usize,
        start_y as usize,
        goal_x as usize,
        goal_y as usize,
    );
    if sx >= ROOM_SIZE || sy >= ROOM_SIZE || gx >= ROOM_SIZE || gy >= ROOM_SIZE {
        return Vec::new();
    }

    let start_idx = sy * ROOM_SIZE + sx;
    let goal_idx = gy * ROOM_SIZE + gx;
    if start_idx == goal_idx {
        return vec![start_x, start_y];
    }

    const INF: u16 = u16::MAX;
    const NO_PREV: u16 = u16::MAX;

    let mut dist = [INF; GRID_LEN];
    let mut prev = [NO_PREV; GRID_LEN];
    let mut heap: BinaryHeap<Reverse<(u16, u16)>> = BinaryHeap::new();

    dist[start_idx] = 0;
    heap.push(Reverse((0, start_idx as u16)));

    while let Some(Reverse((cost, cur_u16))) = heap.pop() {
        let cur = cur_u16 as usize;
        if cost > dist[cur] {
            continue;
        }
        if cur == goal_idx {
            break;
        }

        let cx = (cur % ROOM_SIZE) as isize;
        let cy = (cur / ROOM_SIZE) as isize;

        for (dx, dy) in NEIGHBORS {
            let nx = cx + dx;
            let ny = cy + dy;
            // Keep roads off outer room exit borders (0 and 49).
            if nx <= 0 || ny <= 0 || nx >= (ROOM_SIZE as isize) - 1 || ny >= (ROOM_SIZE as isize) - 1 {
                continue;
            }
            let nidx = (ny as usize) * ROOM_SIZE + (nx as usize);
            if nidx != goal_idx && is_wall(terrain, nidx) {
                continue;
            }

            let step_cost: u16 = if road_mask[nidx] != 0 {
                1
            } else if (terrain[nidx] & TERRAIN_MASK_SWAMP) != 0 {
                10
            } else {
                2
            };

            let next_cost = cost.saturating_add(step_cost);
            if next_cost < dist[nidx] {
                dist[nidx] = next_cost;
                prev[nidx] = cur_u16;
                heap.push(Reverse((next_cost, nidx as u16)));
            }
        }
    }

    if prev[goal_idx] == NO_PREV {
        return Vec::new();
    }

    let mut rev_path: Vec<usize> = Vec::new();
    let mut cur = goal_idx;
    while cur != start_idx {
        rev_path.push(cur);
        cur = prev[cur] as usize;
    }
    rev_path.push(start_idx);
    rev_path.reverse();

    let mut out = Vec::with_capacity(rev_path.len() * 2);
    for idx in rev_path {
        out.push((idx % ROOM_SIZE) as u8);
        out.push((idx / ROOM_SIZE) as u8);
    }
    out
}

#[derive(Clone, Copy)]
struct FlowEdge {
    to: u16,
    rev: u16,
    cap: u16,
}

struct Dinic {
    adj: Vec<Vec<FlowEdge>>,
    level: Vec<i32>,
    iter: Vec<usize>,
}

impl Dinic {
    fn new(n: usize) -> Self {
        Self {
            adj: vec![Vec::new(); n],
            level: vec![-1; n],
            iter: vec![0; n],
        }
    }

    fn add_edge(&mut self, from: usize, to: usize, cap: u16) {
        let rev_from = self.adj[to].len() as u16;
        let rev_to = self.adj[from].len() as u16;
        self.adj[from].push(FlowEdge {
            to: to as u16,
            rev: rev_from,
            cap,
        });
        self.adj[to].push(FlowEdge {
            to: from as u16,
            rev: rev_to,
            cap: 0,
        });
    }

    fn bfs(&mut self, s: usize, t: usize) -> bool {
        self.level.fill(-1);
        let mut queue = Vec::with_capacity(self.adj.len());
        self.level[s] = 0;
        queue.push(s);

        let mut head = 0;
        while head < queue.len() {
            let v = queue[head];
            head += 1;
            let next_lvl = self.level[v] + 1;
            for e in &self.adj[v] {
                let to = e.to as usize;
                if e.cap > 0 && self.level[to] < 0 {
                    self.level[to] = next_lvl;
                    queue.push(to);
                }
            }
        }
        self.level[t] >= 0
    }

    fn dfs(&mut self, v: usize, t: usize, pushed: u16) -> u16 {
        if v == t || pushed == 0 {
            return pushed;
        }
        while self.iter[v] < self.adj[v].len() {
            let idx = self.iter[v];
            let edge = self.adj[v][idx];
            let to = edge.to as usize;
            if edge.cap > 0 && self.level[to] == self.level[v] + 1 {
                let tr = self.dfs(to, t, pushed.min(edge.cap));
                if tr > 0 {
                    self.adj[v][idx].cap -= tr;
                    let rev = edge.rev as usize;
                    self.adj[to][rev].cap += tr;
                    return tr;
                }
            }
            self.iter[v] += 1;
        }
        0
    }

    fn max_flow(&mut self, s: usize, t: usize) -> u32 {
        const INF: u16 = u16::MAX / 2;
        let mut flow = 0u32;
        while self.bfs(s, t) {
            self.iter.fill(0);
            loop {
                let pushed = self.dfs(s, t, INF);
                if pushed == 0 {
                    break;
                }
                flow += pushed as u32;
            }
        }
        flow
    }

    fn reachable_from(&self, s: usize) -> Vec<bool> {
        let mut seen = vec![false; self.adj.len()];
        let mut queue = Vec::with_capacity(self.adj.len());
        seen[s] = true;
        queue.push(s);
        let mut head = 0;
        while head < queue.len() {
            let v = queue[head];
            head += 1;
            for e in &self.adj[v] {
                let to = e.to as usize;
                if e.cap > 0 && !seen[to] {
                    seen[to] = true;
                    queue.push(to);
                }
            }
        }
        seen
    }
}

/// Computes the mathematically minimum set of buildable Rampart tiles separating a protected
/// interior zone from all walkable room exits using Vertex-Split Dinic's Max-Flow / Min-Cut.
///
/// - `terrain`: 2,500-byte room terrain (`RoomTerrain.getRawBuffer()`, bit 0 = wall).
/// - `protect_mask`: 2,500-byte mask where non-zero bytes mark interior tiles to defend.
/// - Ramparts cannot be built on outer border rim tiles (`x <= 1 || y <= 1 || x >= 48 || y >= 48`);
///   those tiles receive infinite vertex capacity so the cut always snaps cleanly inside `2..=47`.
/// - Returns packed `[x0, y0, x1, y1, ...]` of exact minimum-cut rampart tiles.
#[wasm_bindgen]
pub fn min_cut_ramparts(terrain: &[u8], protect_mask: &[u8]) -> Vec<u8> {
    if terrain.len() != GRID_LEN || protect_mask.len() != GRID_LEN {
        return Vec::new();
    }

    const SOURCE: usize = GRID_LEN * 2;
    const SINK: usize = GRID_LEN * 2 + 1;
    const INF: u16 = u16::MAX / 2;

    let mut dinic = Dinic::new(GRID_LEN * 2 + 2);

    // 1. Mark tiles in the unbuildable exit rim (within 1 tile of any walkable room border exit)
    //    as un-cuttable (`INF` capacity) because Screeps forbids building walls/ramparts at `0,1,48,49`.
    let mut exit_zone = [false; GRID_LEN];
    for y in 0..ROOM_SIZE {
        for x in 0..ROOM_SIZE {
            let is_outer = x == 0 || y == 0 || x == ROOM_SIZE - 1 || y == ROOM_SIZE - 1;
            if !is_outer {
                continue;
            }
            let idx = y * ROOM_SIZE + x;
            if is_wall(terrain, idx) {
                continue;
            }
            exit_zone[idx] = true;
            for (dx, dy) in NEIGHBORS {
                let nx = x as isize + dx;
                let ny = y as isize + dy;
                if nx >= 0 && ny >= 0 && nx < ROOM_SIZE as isize && ny < ROOM_SIZE as isize {
                    let nidx = ny as usize * ROOM_SIZE + nx as usize;
                    if !is_wall(terrain, nidx) {
                        exit_zone[nidx] = true;
                    }
                }
            }
        }
    }

    // 2. Build vertex-split graph: each walkable tile `i` splits into `in = 2*i` -> `out = 2*i + 1`.
    for y in 0..ROOM_SIZE {
        for x in 0..ROOM_SIZE {
            let idx = y * ROOM_SIZE + x;
            if is_wall(terrain, idx) {
                continue;
            }
            let v_in = idx * 2;
            let v_out = v_in + 1;
            let is_rim = x <= 1 || y <= 1 || x >= ROOM_SIZE - 2 || y >= ROOM_SIZE - 2;
            let is_protected = protect_mask[idx] != 0;

            if exit_zone[idx] {
                dinic.add_edge(v_in, v_out, INF);
                dinic.add_edge(v_out, SINK, INF);
            } else if is_protected {
                dinic.add_edge(SOURCE, v_in, INF);
                dinic.add_edge(v_in, v_out, INF);
            } else if is_rim {
                // Non-exit border rim tile: still unbuildable in Screeps.
                dinic.add_edge(v_in, v_out, INF);
            } else {
                // Buildable interior tile: can be cut (walled with 1 rampart) at unit cost 1.
                dinic.add_edge(v_in, v_out, 1);
            }

            // 8-connected movement edges (`out(u) -> in(v)` with INF capacity) prevent diagonal leaks!
            for (dx, dy) in NEIGHBORS {
                let nx = x as isize + dx;
                let ny = y as isize + dy;
                if nx < 0 || ny < 0 || nx >= ROOM_SIZE as isize || ny >= ROOM_SIZE as isize {
                    continue;
                }
                let nidx = ny as usize * ROOM_SIZE + nx as usize;
                if !is_wall(terrain, nidx) {
                    dinic.add_edge(v_out, nidx * 2, INF);
                }
            }
        }
    }

    // 3. Solve Max-Flow, then extract exact Minimum Vertex Cut from residual reachability.
    let flow = dinic.max_flow(SOURCE, SINK);
    if flow == 0 || flow >= INF as u32 {
        return Vec::new();
    }

    let reachable = dinic.reachable_from(SOURCE);
    let mut cut = Vec::with_capacity((flow as usize) * 2);

    for y in 2..ROOM_SIZE - 2 {
        for x in 2..ROOM_SIZE - 2 {
            let idx = y * ROOM_SIZE + x;
            if is_wall(terrain, idx) || protect_mask[idx] != 0 || exit_zone[idx] {
                continue;
            }
            if reachable[idx * 2] && !reachable[idx * 2 + 1] {
                cut.push(x as u8);
                cut.push(y as u8);
            }
        }
    }

    cut
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_room() -> Vec<u8> {
        vec![0u8; GRID_LEN]
    }

    fn set_wall(terrain: &mut [u8], x: usize, y: usize) {
        terrain[y * ROOM_SIZE + x] = TERRAIN_MASK_WALL;
    }

    #[test]
    fn bfs_matches_chebyshev_distance_on_open_room() {
        let terrain = empty_room();
        let dist = bfs_distances(&terrain, &[10, 10]);

        assert_eq!(dist[10 * ROOM_SIZE + 10], 0);
        // Diagonal move costs 1 in Screeps (Chebyshev distance)
        assert_eq!(dist[11 * ROOM_SIZE + 11], 1);
        assert_eq!(dist[15 * ROOM_SIZE + 13], 5);
        assert_eq!(dist[0], 10);
    }

    #[test]
    fn bfs_routes_around_walls_and_marks_enclosed_pockets_unreachable() {
        let mut terrain = empty_room();
        // Vertical wall across x = 5 from y = 0..49 with a single doorway at y = 10
        for y in 0..ROOM_SIZE {
            if y != 10 {
                set_wall(&mut terrain, 5, y);
            }
        }
        // Fully enclose tile (20, 20)
        for (dx, dy) in NEIGHBORS {
            set_wall(&mut terrain, (20 + dx) as usize, (20 + dy) as usize);
        }

        let dist = bfs_distances(&terrain, &[4, 2]);
        // Wall itself is unreachable
        assert_eq!(dist[2 * ROOM_SIZE + 5], UNREACHABLE);
        // Going from (4,2) to (6,2) must go down to doorway (5,10) (8 steps) then back up to (6,2) (8 steps) = 16
        assert_eq!(dist[2 * ROOM_SIZE + 6], 16);
        // Enclosed pocket is unreachable
        assert_eq!(dist[20 * ROOM_SIZE + 20], UNREACHABLE);
    }

    #[test]
    fn bfs_supports_multiple_seeds_and_swamps() {
        let mut terrain = empty_room();
        // Swamps (mask 2) are walkable in unweighted BFS
        terrain[10 * ROOM_SIZE + 11] = 2;
        let dist = bfs_distances(&terrain, &[10, 10, 20, 10]);

        assert_eq!(dist[10 * ROOM_SIZE + 11], 1);
        assert_eq!(dist[10 * ROOM_SIZE + 15], 5);
        assert_eq!(dist[10 * ROOM_SIZE + 19], 1);
    }

    #[test]
    fn counts_open_neighbors_accurately() {
        let mut terrain = empty_room();
        // Open interior tile has 8 open neighbors
        assert_eq!(count_open_neighbors(&terrain, 10, 10), 8);
        // Corner tile has only 3 neighbors within bounds
        assert_eq!(count_open_neighbors(&terrain, 0, 0), 3);

        // Surround (25, 25) with 6 walls, leaving 2 harvest slots
        set_wall(&mut terrain, 24, 24);
        set_wall(&mut terrain, 25, 24);
        set_wall(&mut terrain, 26, 24);
        set_wall(&mut terrain, 24, 25);
        set_wall(&mut terrain, 26, 25);
        set_wall(&mut terrain, 25, 26);
        assert_eq!(count_open_neighbors(&terrain, 25, 25), 2);
    }

    #[test]
    fn distance_transform_matches_bruteforce_chebyshev_distance() {
        let mut terrain = empty_room();
        // Add asymmetric walls and isolated pillars to exercise every DP octant.
        for y in 10..20 {
            set_wall(&mut terrain, 15, y);
        }
        set_wall(&mut terrain, 30, 30);
        set_wall(&mut terrain, 35, 12);

        let dt = distance_transform(&terrain);

        // Compare all 2,500 tiles against exact O(N^2) brute-force Chebyshev distance to nearest wall/border.
        for y in 0..ROOM_SIZE {
            for x in 0..ROOM_SIZE {
                let idx = y * ROOM_SIZE + x;
                let mut expected = ROOM_SIZE as u8;
                for wy in 0..ROOM_SIZE {
                    for wx in 0..ROOM_SIZE {
                        let is_border = wx == 0 || wy == 0 || wx == ROOM_SIZE - 1 || wy == ROOM_SIZE - 1;
                        if is_border || is_wall(&terrain, wy * ROOM_SIZE + wx) {
                            let d = x.abs_diff(wx).max(y.abs_diff(wy)) as u8;
                            if d < expected {
                                expected = d;
                            }
                        }
                    }
                }
                assert_eq!(dt[idx], expected, "mismatch at ({x}, {y})");
            }
        }
    }

    #[test]
    fn weighted_dijkstra_routes_around_swamps_and_reuses_roads() {
        let mut terrain = empty_room();
        let mut roads = vec![0u8; GRID_LEN];

        // Put a 5-tile wide swamp bar across y = 10 from x = 10..15
        for x in 10..=15 {
            terrain[10 * ROOM_SIZE + x] = TERRAIN_MASK_SWAMP;
        }
        let path = weighted_shortest_path(&terrain, &roads, 8, 10, 17, 10);
        assert!(!path.is_empty());
        // Should dodge the swamp bar instead of walking straight through all 6 swamp tiles
        let swamp_steps = path
            .chunks_exact(2)
            .filter(|p| (terrain[p[1] as usize * ROOM_SIZE + p[0] as usize] & TERRAIN_MASK_SWAMP) != 0)
            .count();
        assert_eq!(swamp_steps, 0);

        // Now pave an existing road along y = 12 and verify Dijkstra merges onto it
        for x in 8..=17 {
            roads[12 * ROOM_SIZE + x] = 1;
        }
        let merged = weighted_shortest_path(&terrain, &roads, 8, 11, 17, 11);
        let on_road = merged
            .chunks_exact(2)
            .filter(|p| roads[p[1] as usize * ROOM_SIZE + p[0] as usize] != 0)
            .count();
        assert!(on_road >= 6, "expected path to reuse existing road highway, got {on_road}");
    }

    #[test]
    fn min_cut_seals_corridor_chokepoint_and_blocks_all_8_connected_paths() {
        let mut terrain = vec![TERRAIN_MASK_WALL; GRID_LEN];
        // Carve two open rooms separated by a 2-tile wide chokepoint at x = 15, y = 24..=25:
        // Left chamber (connected to West exit x = 0..14, y = 20..30)
        // Right chamber (protected base x = 16..35, y = 20..30)
        for y in 20..=30 {
            for x in 0..=14 {
                terrain[y * ROOM_SIZE + x] = 0;
            }
            for x in 16..=35 {
                terrain[y * ROOM_SIZE + x] = 0;
            }
        }
        terrain[24 * ROOM_SIZE + 15] = 0;
        terrain[25 * ROOM_SIZE + 15] = 0;

        let mut protect = vec![0u8; GRID_LEN];
        protect[25 * ROOM_SIZE + 25] = 1;

        let cut = min_cut_ramparts(&terrain, &protect);
        // Minimum vertex cut across a 2-tile corridor is EXACTLY 2 ramparts at (15,24) and (15,25)!
        assert_eq!(cut.len(), 4, "expected exactly 2 rampart tiles, got {:?}", cut);

        // Verify the cut actually seals the room: placing walls on all cut tiles makes (25,25) unreachable from (0,25)
        let mut sealed = terrain.clone();
        for pair in cut.chunks_exact(2) {
            sealed[pair[1] as usize * ROOM_SIZE + pair[0] as usize] = TERRAIN_MASK_WALL;
        }
        let dist = bfs_distances(&sealed, &[0, 25]);
        assert_eq!(dist[25 * ROOM_SIZE + 25], UNREACHABLE);
    }
}
