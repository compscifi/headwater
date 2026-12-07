/**
 * Test-only hooks. The symbol is not exported from the package entry, so a
 * caller (for example a web route forwarding request fields) cannot reach
 * them, and JSON cannot carry a symbol key.
 */
export const TEST_HOOKS: unique symbol = Symbol("@headwater/matcher test hooks");
