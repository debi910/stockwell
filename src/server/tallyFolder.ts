// PC only: writes a company's Tally XML into a folder of its own, as Tally keeps them.
import fs from 'node:fs';
import path from 'node:path';
import type { Books } from './books';
import { tallyDayBookXml, tallyMastersXml } from './tallyExport';

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 80);

/** Writes one company's Masters.xml and DayBook.xml into <dir>\<Company name (id)>\. */
export function exportCompanyFolder(books: Books, id: string, dir: string) {
  const name = books.company().name || `Company ${id}`;
  const folder = path.join(dir, `${safeName(name) || 'Company'} (${id})`);
  fs.mkdirSync(folder, { recursive: true });
  const masters = tallyMastersXml(books);
  const day = tallyDayBookXml(books);
  const write = (file: string, text: string) => { fs.writeFileSync(`${file}.part`, text); fs.renameSync(`${file}.part`, file); };
  write(path.join(folder, 'Masters.xml'), masters);
  write(path.join(folder, 'DayBook.xml'), day.xml);
  return { folder, vouchers: day.count };
}
