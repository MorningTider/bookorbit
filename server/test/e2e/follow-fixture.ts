import type { FollowCatalog } from '@bookorbit/types';
import { writeZipArchive } from '../../src/common/utils/zip-rewrite';

export function catalog(count: number, completed = false): FollowCatalog {
  return {
    provider: 'fanqie',
    sourceBookId: '1234567890123456',
    title: '连载样本',
    status: completed ? 'completed' : 'ongoing',
    statusEvidence: completed ? '已完结' : '连载中',
    restrictedChapters: 0,
    chapters: Array.from({ length: count }, (_, i) => ({ id: String(i + 101), title: `第${i + 1}章` })),
  };
}

export async function writeBook(path: string, { title, chapters }: FollowCatalog) {
  const items = chapters.map(({ id }) => `<item id="c${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('');
  const spine = chapters.map(({ id }) => `<itemref idref="c${id}"/>`).join('');
  const links = chapters.map(({ id, title }) => `<li><a href="${id}.xhtml">${title}</a></li>`).join('');
  const file = (name: string, xml: string) => ({ name, source: Buffer.from(xml) });
  await writeZipArchive(path, [
    { ...file('mimetype', 'application/epub+zip'), store: true },
    file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
    file(
      'book.opf',
      `<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${items}</manifest><spine>${spine}</spine></package>`,
    ),
    file('nav.xhtml', `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${links}</ol></nav></body></html>`),
    ...chapters.map(({ id, title }) => file(`${id}.xhtml`, `<html><body><h1>${title}</h1><p>正文${id}，版本${chapters.length}</p></body></html>`)),
  ]);
}
