import { ConflictException } from '@nestjs/common';
import { posix } from 'node:path';
import type { CheerioAPI } from 'cheerio';
import type { FollowChapterSnapshot } from '@bookorbit/types';

const selector = 'nav[epub\\:type="toc"]#inline-toc';

function readGroups($: CheerioAPI, path: string, chapters: readonly FollowChapterSnapshot[]) {
  const nav = $(selector);
  const lists = nav.children('ol');
  if (nav.length !== 1 || !lists.length || nav.children('h3').length !== lists.length) throw new ConflictException('无法安全追加分卷目录');
  let index = 0;
  const groups = lists.toArray().map((node) => {
    const list = $(node);
    const heading = list.prev('h3');
    const title = heading.text().trim();
    const before = index;
    const entries = list.children('li');
    if (!title || heading.children().length || !entries.length || entries.length !== list.children().length)
      throw new ConflictException('分卷目录结构无效');
    for (const entry of entries) {
      const chapter = chapters[index++];
      const link = $(entry).children('a');
      if (
        !chapter ||
        link.length !== 1 ||
        $(entry).children().length !== 1 ||
        link.children().length ||
        link.attr('href') !== posix.relative(posix.dirname(path), chapter.href) ||
        link.text().trim() !== chapter.title
      )
        throw new ConflictException('分卷目录与正文不对应');
    }
    return { title, before, heading, list, entries };
  });
  if (index !== chapters.length) throw new ConflictException('分卷目录缺少章节');
  return { nav, groups };
}

export function appendInlineVolumeToc(
  path: string,
  oldNav: CheerioAPI,
  newNav: CheerioAPI,
  baseline: readonly FollowChapterSnapshot[],
  incoming: readonly FollowChapterSnapshot[],
  volumes: ReadonlyMap<string, { before: number; title: string }>,
) {
  if (posix.basename(path) !== 'table-of-contents.html' || (!oldNav(selector).children('h3').length && !newNav(selector).children('h3').length))
    return false;
  const original = readGroups(oldNav, path, baseline);
  const next = readGroups(newNav, path, incoming);
  for (const [i, group] of original.groups.entries()) {
    const candidate = next.groups[i];
    if (!candidate || group.title !== candidate.title || group.before !== candidate.before) throw new ConflictException('分卷目录改写了原有分组');
  }
  const added = next.groups.slice(original.groups.length);
  const pages = [...volumes.values()];
  if (added.length !== pages.length || added.some((group, i) => group.before !== pages[i]!.before || group.title !== pages[i]!.title))
    throw new ConflictException('新增目录与卷标题页不对应');

  // Only the last existing list can grow. Keep the original links and labels intact.
  const last = original.groups.at(-1)!;
  const tail = next.groups[original.groups.length - 1]!.entries.slice(last.entries.length);
  last.list.append(
    tail
      .toArray()
      .map((node) => newNav.xml(node))
      .join(''),
  );
  for (const group of added) original.nav.append(newNav.xml(group.heading), newNav.xml(group.list));
  return true;
}
