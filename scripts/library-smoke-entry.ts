// Test-only entry point: re-exports the pure manifest modules so Node can
// exercise them without a DOM. Bundled by scripts/test-library.mjs.
export { CORE_PACKS, CORE_STATS, CORE_KITS } from "../src/library/packs/core/manifest";
export { CORE_AUDIO, CORE_ASSET_DEFS } from "../src/library/packs/core/generated";
export {
  validateSamplePack,
  parseSamplePack,
  categoryOf,
  categoryLabel,
  typeLabel,
  licenseLabel,
  slugify,
  titleFromFilename,
  isSupportedAudioFile,
  inferAssetTypeFromName,
  inferBpmFromName,
  inferKeyFromName,
  inferTagsFromName,
  makeAssetId,
} from "../src/library/manifest";
export { ASSET_TYPES, DRUM_LANE_IDS } from "../src/library/types";
