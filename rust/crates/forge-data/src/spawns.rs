//! Spawn point reduction (port of tools/lib/data/spawns.js): round to two decimals, drop
//! near-identical points, cap the points kept per entity per map with an even spread
//! (farthest-point sampling from the point nearest the centroid); the distinct points the cap
//! leaves out are kept apart (`more`). Output sorted by x then y.

use forge_guide::js::{Obj, V};
use rustc_hash::FxHashMap;

use crate::jsv::{arr, round2};
use crate::maps::Frame;

pub type P = [f64; 2];

#[derive(Clone, Copy, Debug)]
pub struct SpawnOptions {
	pub cap: usize,
	pub dedupe: f64,
}

pub const DEFAULTS: SpawnOptions = SpawnOptions { cap: 24, dedupe: 0.3 };

fn by_xy(a: &P, b: &P) -> std::cmp::Ordering {
	let d = a[0] - b[0];
	let d = if d != 0.0 { d } else { a[1] - b[1] };
	d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
}

fn dedupe(points: &[P], eps: f64) -> Vec<P> {
	let mut sorted = points.to_vec();
	sorted.sort_by(by_xy);
	let mut out: Vec<P> = Vec::new();
	if eps <= 0.0 {
		for p in sorted {
			if out.last().is_none_or(|l| l[0] != p[0] || l[1] != p[1]) {
				out.push(p);
			}
		}
		return out;
	}
	let mut grid: FxHashMap<(i64, i64), Vec<P>> = FxHashMap::default();
	let eps2 = eps * eps;
	for p in sorted {
		let gx = (p[0] / eps).floor() as i64;
		let gy = (p[1] / eps).floor() as i64;
		let mut near = false;
		'o: for dx in -1..=1 {
			for dy in -1..=1 {
				let Some(cell) = grid.get(&(gx + dx, gy + dy)) else { continue };
				for q in cell {
					let ex = q[0] - p[0];
					let ey = q[1] - p[1];
					if ex * ex + ey * ey <= eps2 {
						near = true;
						break 'o;
					}
				}
			}
		}
		if near {
			continue;
		}
		grid.entry((gx, gy)).or_default().push(p);
		out.push(p);
	}
	out
}

/// Indices into `points` of the spread pick (sorted by x, y).
fn spread(points: &[P], cap: usize) -> Vec<usize> {
	if points.len() <= cap {
		return (0..points.len()).collect();
	}
	let (mut cx, mut cy) = (0.0, 0.0);
	for p in points {
		cx += p[0];
		cy += p[1];
	}
	cx /= points.len() as f64;
	cy /= points.len() as f64;
	let mut first = 0;
	let mut best = f64::INFINITY;
	for (i, p) in points.iter().enumerate() {
		let dx = p[0] - cx;
		let dy = p[1] - cy;
		let d = dx * dx + dy * dy;
		if d < best {
			best = d;
			first = i;
		}
	}
	let mut min_d = vec![f64::INFINITY; points.len()];
	let mut chosen = Vec::new();
	let mut next = first;
	while chosen.len() < cap {
		chosen.push(next);
		let [px, py] = points[next];
		min_d[next] = -1.0;
		let mut far: i64 = -1;
		let mut far_d = -1.0;
		for i in 0..points.len() {
			if min_d[i] < 0.0 {
				continue;
			}
			let dx = points[i][0] - px;
			let dy = points[i][1] - py;
			let d = dx * dx + dy * dy;
			if d < min_d[i] {
				min_d[i] = d;
			}
			if min_d[i] > far_d {
				far_d = min_d[i];
				far = i as i64;
			}
		}
		if far < 0 {
			break;
		}
		next = far as usize;
	}
	chosen.sort_by(|&a, &b| by_xy(&points[a], &points[b]));
	chosen
}

fn valid_points(points: &[P]) -> Vec<P> {
	points
		.iter()
		.filter_map(|p| {
			let x = round2(p[0]);
			let y = round2(p[1]);
			(x.is_finite() && y.is_finite() && (0.0..=100.0).contains(&x) && (0.0..=100.0).contains(&y)).then_some([x, y])
		})
		.collect()
}

pub struct Reduced {
	pub pts: Vec<P>,
	pub more: Vec<P>,
}

pub fn reduce_spawns(points: &[P], o: SpawnOptions) -> Reduced {
	let all = dedupe(&valid_points(points), o.dedupe);
	let pick = spread(&all, o.cap);
	let pts: Vec<P> = pick.iter().map(|&i| all[i]).collect();
	if pts.len() == all.len() {
		return Reduced { pts, more: Vec::new() };
	}
	let mut kept = vec![false; all.len()];
	for &i in &pick {
		kept[i] = true;
	}
	let more = all.iter().enumerate().filter(|(i, _)| !kept[*i]).map(|(_, p)| *p).collect();
	Reduced { pts, more }
}

pub fn points_v(pts: &[P]) -> V {
	arr(pts.iter().map(|p| arr(vec![V::Num(p[0]), V::Num(p[1])])).collect())
}

/// `{ f, pts }` plus `more` when the cap left points out.
pub fn spawn_record(f: &str, r: &Reduced) -> V {
	let o = Obj::new();
	o.set("f", f);
	o.set("pts", points_v(&r.pts));
	if !r.more.is_empty() {
		o.set("more", points_v(&r.more));
	}
	V::Obj(o)
}

/// `[[x, y], ...]` of a JS points array (`Number` of each).
pub fn points_of(v: &V) -> Vec<P> {
	v.items().iter().map(|p| [p.num_at(0), p.num_at(1)]).collect()
}

/// pfQuest coords `[[x, y, areaId, respawn], ...]` -> spawns per UiMapID (era frame) and the
/// points dropped because their area has no UiMap.
pub fn era_spawns(coords: &[V], resolve_area: &dyn Fn(f64) -> Option<i64>, o: SpawnOptions) -> (V, usize) {
	let mut per_map: Vec<(i64, Vec<P>)> = Vec::new();
	let mut unmapped = 0;
	for c in coords {
		if !c.is_arr() || c.len() < 3 {
			continue;
		}
		let Some(map) = resolve_area(c.num_at(2)) else {
			unmapped += 1;
			continue;
		};
		let p = [c.num_at(0), c.num_at(1)];
		match per_map.iter_mut().find(|(m, _)| *m == map) {
			Some((_, l)) => l.push(p),
			None => per_map.push((map, vec![p])),
		}
	}
	per_map.sort_by_key(|(m, _)| *m);
	let spawns = Obj::new();
	for (map, pts) in per_map {
		let r = reduce_spawns(&pts, o);
		if !r.pts.is_empty() {
			spawns.set(&map.to_string(), spawn_record("e", &r));
		}
	}
	(V::Obj(spawns), unmapped)
}

/// A city's map spans at most this many yards across, a zone's more.
pub const INNER_MAX: f64 = 1500.0;

/// A continent's map spans at least this many yards across, a zone's less (the widest, The
/// Barrens, about 10,000). A zone's box can lie inside another zone's (Mulgore's inside The
/// Barrens'), so a map's size, not its box, tells a continent.
pub const CONTINENT_MIN: f64 = 20000.0;

/// Two points of one entity on two maps this close (yards) are one spawn listed twice.
pub const SAME_SPAWN_YARDS: f64 = 30.0;

fn extent(f: &Frame) -> f64 {
	(f.right - f.left).abs().max((f.bottom - f.top).abs())
}

/// Whether a map's frame is a city's: at most INNER_MAX yards across.
pub fn city(f: Option<&Frame>) -> bool {
	f.is_some_and(|f| extent(f) <= INNER_MAX)
}

/// Whether a map's frame is a continent's: at least CONTINENT_MIN yards across.
pub fn continent(f: Option<&Frame>) -> bool {
	f.is_some_and(|f| extent(f) >= CONTINENT_MIN)
}

/// Whether frame `a` holds frame `b` inside it: one continent, `b`'s box within `a`'s and smaller.
fn holds(a: Option<&Frame>, b: Option<&Frame>) -> bool {
	let (Some(a), Some(b)) = (a, b) else { return false };
	let bx = (b.left.min(b.right), b.left.max(b.right), b.top.min(b.bottom), b.top.max(b.bottom));
	let ax = (a.left.min(a.right), a.left.max(a.right), a.top.min(a.bottom), a.top.max(a.bottom));
	b.c == a.c && bx.0 >= ax.0 && bx.1 <= ax.1 && bx.2 >= ax.2 && bx.3 <= ax.3 && (bx.1 - bx.0) * (bx.3 - bx.2) < (ax.1 - ax.0) * (ax.3 - ax.2)
}

/// Whether `b` is the inner one of two maps that hold one place, the one the Codex lists first: a
/// city's map beside a zone's, or a frame inside the other's.
pub fn more_inner(b: Option<&Frame>, a: Option<&Frame>) -> bool {
	(city(b) && !city(a)) || holds(a, b)
}

/// One point of one map's list (`more`: the cap's leftovers), in world yards.
struct Placed {
	map: usize,
	more: bool,
	i: usize,
	c: f64,
	wx: f64,
	wy: f64,
}

/// One copy per spawn on a continent's map: a spawn listed on a continent's map and on a zone's or a
/// city's stays off the continent's. A city's map and its zone's keep theirs here (a city's
/// rectangle reaches past its walls, so which of the two holds a point is the sources' to say:
/// merge.rs keeps QuestieDB's), as do two zones whose rectangles overlap unless `zone_of` is given
/// via [`drop_map_copies_with_zones`]. A map left without `pts` takes its `more`, or goes.
/// `frame_of(map, f)`: the frame a map's points are in. -> the new spawns and the points dropped,
/// None when nothing changes.
pub fn drop_map_copies(spawns: &V, frame_of: &dyn Fn(i64, &str) -> Option<Frame>) -> Option<(V, usize)> {
	drop_map_copies_with_zones(spawns, frame_of, None)
}

/// Like [`drop_map_copies`], and when `zone_of` is supplied also drops a spawn's copy on another
/// zone's overlapping map frame when a copy stands within [`SAME_SPAWN_YARDS`] on the zone `zone_of`
/// says the point stands in (#2875). City-vs-zone pairs stay untouched here so underground cities
/// and city-wall overlaps keep their source-level resolution.
pub fn drop_map_copies_with_zones(spawns: &V, frame_of: &dyn Fn(i64, &str) -> Option<Frame>, zone_of: Option<&dyn Fn(i64, f64, f64, &[i64]) -> Option<i64>>) -> Option<(V, usize)> {
	let entries = spawns.entries();
	let map_ids: Vec<Option<i64>> = entries
		.iter()
		.map(|(key, _)| {
			let id = forge_guide::js::str_to_num(key);
			id.is_finite().then_some(id as i64)
		})
		.collect();
	let frames: Vec<Option<Frame>> = entries.iter().zip(&map_ids).map(|((_, s), id)| id.and_then(|m| frame_of(m, &s.get("f").to_js_string()))).collect();
	// outer[a][b]: map a is a continent's and map b a zone's or a city's.
	let outer: Vec<Vec<bool>> = (0..frames.len()).map(|a| (0..frames.len()).map(|b| continent(frames[a].as_ref()) && frames[b].is_some() && !continent(frames[b].as_ref())).collect()).collect();
	// zone_pair[a][b]: two distinct non-continent, non-city zones on the same continent.
	let zone_pair: Vec<Vec<bool>> = if zone_of.is_some() {
		(0..frames.len())
			.map(|a| {
				(0..frames.len())
					.map(|b| {
						a != b
							&& matches!(
								(frames[a].as_ref(), frames[b].as_ref()),
								(Some(fa), Some(fb))
									if fa.c == fb.c
										&& !continent(Some(fa))
										&& !continent(Some(fb))
										&& !city(Some(fa))
										&& !city(Some(fb))
							)
					})
					.collect()
			})
			.collect()
	} else {
		Vec::new()
	};
	if !outer.iter().flatten().any(|x| *x) && !zone_pair.iter().flatten().any(|x| *x) {
		return None;
	}
	let lists: Vec<[Vec<P>; 2]> = entries.iter().map(|(_, s)| [points_of(&s.get("pts")), points_of(&s.get("more"))]).collect();
	let mut placed: Vec<Placed> = Vec::new();
	for (map, fr) in frames.iter().enumerate() {
		let Some(fr) = fr else { continue };
		for (k, list) in lists[map].iter().enumerate() {
			for (i, p) in list.iter().enumerate() {
				placed.push(Placed { map, more: k == 1, i, c: fr.c, wx: fr.top + (fr.bottom - fr.top) * p[1] / 100.0, wy: fr.left + (fr.right - fr.left) * p[0] / 100.0 });
			}
		}
	}
	let cell = |p: &Placed| (p.c as i64, (p.wx / SAME_SPAWN_YARDS).floor() as i64, (p.wy / SAME_SPAWN_YARDS).floor() as i64);
	let mut grid: FxHashMap<(i64, i64, i64), Vec<usize>> = FxHashMap::default();
	for (j, p) in placed.iter().enumerate() {
		grid.entry(cell(p)).or_default().push(j);
	}
	// A continent's point goes when a zone's or a city's map holds the same spawn; a zone's copy
	// goes when a copy stands within SAME_SPAWN_YARDS on the zone `zone_of` says the point is in.
	let copy = |a: &Placed| -> bool {
		let (c, gx, gy) = cell(a);
		let mut near_zone: Vec<&Placed> = Vec::new();
		for x in gx - 1..=gx + 1 {
			for y in gy - 1..=gy + 1 {
				let Some(l) = grid.get(&(c, x, y)) else { continue };
				for &o in l {
					let b = &placed[o];
					if (a.wx - b.wx).hypot(a.wy - b.wy) > SAME_SPAWN_YARDS {
						continue;
					}
					if outer[a.map][b.map] {
						return true;
					}
					if !zone_pair.is_empty() && zone_pair[a.map][b.map] {
						near_zone.push(b);
					}
				}
			}
		}
		let Some(zfn) = zone_of else { return false };
		if near_zone.is_empty() {
			return false;
		}
		let Some(a_id) = map_ids[a.map] else { return false };
		let mut cands = vec![a_id];
		for b in &near_zone {
			if let Some(bid) = map_ids[b.map] {
				if !cands.contains(&bid) {
					cands.push(bid);
				}
			}
		}
		let Some(z) = zfn(c, a.wx, a.wy, &cands) else { return false };
		if z == a_id {
			return false;
		}
		// Drop `a` only when a nearby copy `b` on zone `z` agrees (itself or at the pair's midpoint),
		// so rounding across a jagged border can never drop both copies.
		near_zone.iter().any(|b| map_ids[b.map] == Some(z) && (zfn(c, b.wx, b.wy, &cands) == Some(z) || zfn(c, (a.wx + b.wx) * 0.5, (a.wy + b.wy) * 0.5, &cands) == Some(z)))
	};
	let mut gone: Vec<[Vec<bool>; 2]> = lists.iter().map(|[a, b]| [vec![false; a.len()], vec![false; b.len()]]).collect();
	let mut n = 0;
	for p in &placed {
		if copy(p) {
			gone[p.map][p.more as usize][p.i] = true;
			n += 1;
		}
	}
	if n == 0 {
		return None;
	}
	let out = Obj::new();
	for (map, (key, s)) in entries.iter().enumerate() {
		let keep = |k: usize| -> Vec<P> { lists[map][k].iter().zip(&gone[map][k]).filter(|(_, g)| !**g).map(|(p, _)| *p).collect() };
		let (pts, more) = (keep(0), keep(1));
		let r = if pts.is_empty() { reduce_spawns(&more, SpawnOptions { dedupe: 0.0, ..DEFAULTS }) } else { Reduced { pts, more } };
		if r.pts.is_empty() {
			continue;
		}
		let rec = Obj::new();
		for (k, v) in s.entries() {
			if &*k != "pts" && &*k != "more" {
				rec.set(&k, v);
			}
		}
		rec.set("pts", points_v(&r.pts));
		if !r.more.is_empty() {
			rec.set("more", points_v(&r.more));
		}
		out.set(key, V::Obj(rec));
	}
	Some((V::Obj(out), n))
}

#[cfg(test)]
mod tests {
	use super::*;
	use forge_guide::js::{parse_json, stringify};

	// Real Era frames for Arathi Highlands (1417), The Hinterlands (1425), Dun Morogh (1426) and
	// Ironforge (1455).
	fn frame_of(map: i64, _f: &str) -> Option<Frame> {
		match map {
			1417 => Some(Frame { c: 0.0, left: -870.833, right: -4470.833, top: -133.333, bottom: -2533.333 }),
			1425 => Some(Frame { c: 0.0, left: -1587.5, right: -5437.5, top: 1456.25, bottom: -1110.417 }),
			1426 => Some(Frame { c: 0.0, left: 1712.5, right: -3212.5, top: -3800.0, bottom: -7083.333 }),
			1455 => Some(Frame { c: 0.0, left: -308.333, right: -1345.833, top: -4510.417, bottom: -5202.083 }),
			_ => None,
		}
	}

	#[test]
	fn overlapping_zone_copy_drops_wrong_zone_and_keeps_standing_zone_2875() {
		// The Ancient Egg (object 175889) in pfQuest: listed on both Arathi Highlands (1417, smaller
		// frame) and The Hinterlands (1425), ~5.7 yd apart at Jintha'Alor.
		let spawns = parse_json(r#"{"1417":{"f":"e","pts":[[81.3,26.2]]},"1425":{"f":"e","pts":[[57.6,86.8]]}}"#).unwrap();
		let zone_of = |_c: i64, _wx: f64, _wy: f64, cands: &[i64]| cands.contains(&1425).then_some(1425);
		let (out, dropped) = drop_map_copies_with_zones(&spawns, &frame_of, Some(&zone_of)).unwrap();
		assert_eq!(dropped, 1);
		assert_eq!(stringify(&out, None), r#"{"1425":{"f":"e","pts":[[57.6,86.8]]}}"#);
	}

	#[test]
	fn single_map_and_distinct_border_spawns_are_kept() {
		// A spawn listed on only one map is untouched even if zone_of says otherwise.
		let one = parse_json(r#"{"1425":{"f":"e","pts":[[57.6,86.8]]}}"#).unwrap();
		let always_arathi = |_c: i64, _wx: f64, _wy: f64, _cands: &[i64]| Some(1417);
		assert!(drop_map_copies_with_zones(&one, &frame_of, Some(&always_arathi)).is_none());

		// Two nearby spawns on opposite sides of the border (wx > -800 -> 1425, wx <= -800 -> 1417):
		// each stands in its own zone, so both stay.
		let border = parse_json(r#"{"1417":{"f":"e","pts":[[81.3,28.0]]},"1425":{"f":"e","pts":[[57.6,87.5]]}}"#).unwrap();
		let split = |_c: i64, wx: f64, _wy: f64, _cands: &[i64]| Some(if wx > -800.0 { 1425 } else { 1417 });
		assert!(drop_map_copies_with_zones(&border, &frame_of, Some(&split)).is_none());
	}

	#[test]
	fn city_and_zone_pair_is_not_dropped_by_zone_rule() {
		let spawns = parse_json(r#"{"1426":{"f":"e","pts":[[53.8,34.1]]},"1455":{"f":"e","pts":[[60.9,58.9]]}}"#).unwrap();
		let always_dm = |_c: i64, _wx: f64, _wy: f64, _cands: &[i64]| Some(1426);
		assert!(drop_map_copies_with_zones(&spawns, &frame_of, Some(&always_dm)).is_none());
	}
}
