export const isCustomDistribution = import.meta.env.VITE_CUSTOM_DISTRIBUTION === 'synology'
export const distributionName = isCustomDistribution ? 'BookLibrary-SPK' : 'BookOrbit'
const commit = String(import.meta.env.VITE_CUSTOM_SOURCE_COMMIT ?? '')
export const customSourceUrl = /^[a-f0-9]{40}$/.test(commit)
  ? `https://github.com/MorningTider/bookorbit/tree/${commit}`
  : 'https://github.com/MorningTider/bookorbit/tree/bookorbit-custom'
export const modificationDate = String(import.meta.env.VITE_CUSTOM_MODIFICATION_DATE ?? '2026-12-01')
