/**
 * Built-in pack audio is imported as a data URL at build time (esbuild `dataurl`
 * loader). Keeping the declaration here lets `tsc --noEmit` typecheck the
 * generated pack module without bundler-specific config.
 */
declare module "*.wav" {
  const dataUrl: string;
  export default dataUrl;
}
