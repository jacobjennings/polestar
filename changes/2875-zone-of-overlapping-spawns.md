---
section: forge
---
- `forge data build`: spawns and placed objects whose world coordinates fall
  inside two zones' overlapping map frames now stay on the zone the point
  stands in (from `Polestar_Nav`'s WMO areas and terrain chunks) instead of
  being kept on both maps or placed on the smaller frame's map (thanks Fitz,
  #2875).
