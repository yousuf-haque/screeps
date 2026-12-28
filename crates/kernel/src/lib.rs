use wasm_bindgen::prelude::*;

/// Minimal scalar interop check across the JS <-> WASM boundary.
#[wasm_bindgen]
pub fn add(a: i32, b: i32) -> i32 {
    a.wrapping_add(b)
}

/// Minimal typed-array (`Uint8Array`) slice interop check across the JS <-> WASM boundary.
#[wasm_bindgen]
pub fn sum_bytes(data: &[u8]) -> u32 {
    data.iter().map(|&b| b as u32).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_integers() {
        assert_eq!(add(2, 3), 5);
    }

    #[test]
    fn sums_byte_slice() {
        assert_eq!(sum_bytes(&[1, 2, 3, 250]), 256);
    }
}
