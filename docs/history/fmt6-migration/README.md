# fmt 6 migration check (October 2026, finished)

**Status:** history. These two scripts proved that the fmt 6 pack (station throats in the
paths) decodes to exactly the fmt 5 pack once the throats are stripped. fmt 5 packs no
longer exist, so they cannot be rerun as they are (they also import the client from a
path that has since moved).

- `strip_throats.mjs`: strips the throats from a v1 atlas file to make a fmt 5 comparison pack.
- `check_pack_roundtrip.mjs`: decodes both packs with the client code and compares every row.
