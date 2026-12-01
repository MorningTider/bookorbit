import { BadRequestException, ForbiddenException } from '@nestjs/common';

export function resolveSourceFolder(library: { readOnly?: boolean; folders: readonly { id: number }[] }, folderId?: number): number {
  if (library.readOnly) throw new ForbiddenException('Library is read-only');
  if (folderId !== undefined) {
    if (!library.folders.some((folder) => folder.id === folderId)) throw new BadRequestException('Folder does not belong to this library');
    return folderId;
  }
  if (library.folders.length !== 1) throw new BadRequestException('Select a download folder before submitting this source job');
  return library.folders[0]!.id;
}
