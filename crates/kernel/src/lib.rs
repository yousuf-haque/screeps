use wasm_bindgen::prelude::*;

/// Standard Screeps room width/height in tiles.
pub const ROOM_SIZE: usize = 50;
/// Total tiles in a 50x50 room grid (`y * 50 + x`).
pub const GRID_LEN: usize = ROOM_SIZE * ROOM_SIZE;
/// Bitmask for impassable wall tiles in `RoomTerrain.getRawBuffer()`.
pub const TERRAIN_MASK_WALL: u8 = 1;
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
}
