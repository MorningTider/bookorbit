export function selectSourceDestination(libraries: readonly { id: number }[], preferredId: number | null): number | null {
  if (libraries.some((library) => library.id === preferredId)) return preferredId
  return libraries.length === 1 ? libraries[0]!.id : null
}

export function selectSourceFolder(folders: readonly { id: number }[], preferredId: number | null): number | null {
  if (folders.some((folder) => folder.id === preferredId)) return preferredId
  return folders.length === 1 ? folders[0]!.id : null
}
