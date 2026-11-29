//! Where `forge build`'s data stage reads the walking maps for the zone a spawn stands in (#2875),
//! and its key part for them (lib.rs walking_maps_root, walking_maps_key). The data pack carries
//! only addon/Polestar_Nav/PACK.json (pack-spec.json), so a build on the pack reads the checkout's
//! maps: read from the pack, the lookup was empty and the build kept the smaller-frame rule in
//! silence, unlike a build in a full checkout.

use forge::{walking_maps_key, walking_maps_root, WALKING_MAPS};
use std::path::{Path, PathBuf};

fn tmp(name: &str) -> PathBuf {
	let d = std::env::temp_dir().join(format!("forge-{name}-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&d);
	std::fs::create_dir_all(&d).unwrap();
	d
}

fn repo() -> PathBuf {
	Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap()
}

/// A root as the data pack unpacks: the maps' PACK.json and no maps.
fn pack(dir: &Path, pack_json: &str) -> PathBuf {
	let root = dir.join("pack");
	std::fs::create_dir_all(root.join(WALKING_MAPS)).unwrap();
	std::fs::write(root.join(WALKING_MAPS).join("PACK.json"), pack_json).unwrap();
	root
}

/// A root with walking maps, as a checkout has.
fn checkout(dir: &Path, name: &str, pack_json: &str) -> PathBuf {
	let root = dir.join(name);
	std::fs::create_dir_all(root.join(WALKING_MAPS).join("Nav")).unwrap();
	std::fs::write(root.join(WALKING_MAPS).join("Nav/Nav0.lua"), "-- maps").unwrap();
	std::fs::write(root.join(WALKING_MAPS).join("PACK.json"), pack_json).unwrap();
	root
}

#[test]
fn a_build_on_the_data_pack_reads_the_checkout_s_walking_maps() {
	let d = tmp("walking-maps-root");
	let (pack, co) = (pack(&d, "{}"), checkout(&d, "co", "{}"));
	assert_eq!(walking_maps_root(&pack, &co), co, "the pack has no maps: the checkout's");
	assert_eq!(walking_maps_root(&co, &co), co, "a full checkout as the data root: its own");
	let other = checkout(&d, "other", "{}");
	assert_eq!(walking_maps_root(&other, &co), other, "a data root with maps (--data-root) keeps its own");
	let bare = d.join("bare");
	std::fs::create_dir_all(&bare).unwrap();
	assert_eq!(walking_maps_root(&pack, &bare), pack, "no maps anywhere: the data root, and the build says so");
	let _ = std::fs::remove_dir_all(&d);
}

/// The repository's own layout and the pack's list: the maps are in the checkout and not in the pack.
#[test]
fn this_checkout_has_the_walking_maps_and_the_data_pack_only_their_pack_json() {
	let d = tmp("walking-maps-repo");
	let pack = pack(&d, "{}");
	assert_eq!(walking_maps_root(&pack, &repo()), repo(), "{WALKING_MAPS}/Nav is in the checkout");
	let spec = std::fs::read_to_string(repo().join("rust/crates/forge/src/pack-spec.json")).unwrap();
	let packed: Vec<&str> = spec.lines().filter(|l| l.contains("addon/Polestar_Nav")).map(str::trim).collect();
	assert_eq!(packed, ["\"addon/Polestar_Nav/PACK.json\","], "the data pack lists the maps' PACK.json alone; if it comes to carry the maps, a pack build reads those");
	let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn the_data_key_follows_the_walking_maps_the_build_reads() {
	let d = tmp("walking-maps-key");
	let (pack, co) = (pack(&d, r#"{"files":"packed"}"#), checkout(&d, "co", r#"{"files":"a"}"#));
	let root = walking_maps_root(&pack, &co).to_path_buf();
	let base = walking_maps_key(&root);
	assert_eq!(base, walking_maps_key(&root), "the same maps: the same key");
	// The checkout's maps repacked: the data is built again.
	std::fs::write(co.join(WALKING_MAPS).join("PACK.json"), r#"{"files":"b"}"#).unwrap();
	let repacked = walking_maps_key(walking_maps_root(&pack, &co));
	assert_ne!(base, repacked, "a repack of the maps the build reads");
	// The pack's PACK.json is not what the build reads.
	std::fs::write(pack.join(WALKING_MAPS).join("PACK.json"), r#"{"files":"another pack"}"#).unwrap();
	assert_eq!(repacked, walking_maps_key(walking_maps_root(&pack, &co)), "the pack's PACK.json names maps the build does not read");
	// No maps to read is its own key, so the data is built again once they are there.
	let bare = d.join("bare");
	std::fs::create_dir_all(&bare).unwrap();
	let none = walking_maps_key(walking_maps_root(&pack, &bare));
	assert_eq!(none, "no walking maps");
	assert_ne!(none, repacked);
	let _ = std::fs::remove_dir_all(&d);
}
