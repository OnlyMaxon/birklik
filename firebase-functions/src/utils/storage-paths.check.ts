/**
 * Прогон правил разбора адресов снимков.
 *
 * ```
 * pnpm paths:check
 * ```
 *
 * Зачем он есть. `ownedImagePath` — единственное, что стоит между списком
 * снимков (его пишет сам человек) и удалением файлов под сервис-аккаунтом,
 * которому в хранилище можно всё. Ошибка здесь означает либо стёртые чужие
 * фотографии, либо не удалённые свои. Проверить это глазами не выходит: видов
 * адреса шесть, они копились годами, и два прежних разборщика из четырёх уже
 * расходились — ценой 49 и 124 живых снимков.
 *
 * Прогона проверок у функций нет вовсе (аудит 2026-12-24, пункт 35), поэтому
 * здесь обычный скрипт на `ts-node`, как `payments:stuck` и `boost:list` рядом.
 * Сети и ключей не требует, боевой базы не касается.
 */
import {folderOwner, imageStoragePath, ownedImagePath} from './storage-paths';

const OWNER = 'uid-owner';
const STRANGER = 'uid-stranger';
const PATH = `properties/${OWNER}/1700000000_photo.webp`;

let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  const mark = ok ? ' ✔' : ' ✘';
  console.log(`${mark} ${name}`);
  if (!ok) {
    console.log(`     ждали:  ${JSON.stringify(expected)}`);
    console.log(`     вышло:  ${JSON.stringify(actual)}`);
  }
}

console.log('=== 1. Все шесть видов адреса разбираются в один путь ===');
const forms: Array<[string, string]> = [
  ['относительный через прокси', `/api/images/${PATH}`],
  ['полный через прокси (кладёт приложение)', `https://birklik.az/api/images/${PATH}`],
  ['download-URL с токеном', `https://firebasestorage.googleapis.com/v0/b/x.appspot.com/o/${encodeURIComponent(PATH)}?alt=media&token=abc`],
  ['старый storage.googleapis.com', `https://storage.googleapis.com/x.appspot.com/${PATH}`],
  ['древний gs://', `gs://x.appspot.com/${PATH}`],
  ['уже готовый путь', PATH]
];
for (const [name, source] of forms) {
  check(name, imageStoragePath(source), PATH);
}

console.log('\n=== 2. Посторонние пути не разбираются вовсе ===');
check('чужой префикс', imageStoragePath('secrets/key.txt'), null);
check('переход на уровень выше', imageStoragePath('properties/../secrets/key.txt'), null);
check('переход в закодированном виде', imageStoragePath('/api/images/properties/..%2F..%2Fsecrets'), null);
check('пустая строка', imageStoragePath(''), null);

console.log('\n=== 2б. А живые имена файлов проходить ОБЯЗАНЫ ===');
// ⚠️ Отдельным разделом, и не для полноты. Проверку имён однажды уже написали
// слишком строгой — только латиница, — и она отвергала `фото.jpg` и
// `şəkil.jpg`, то есть половину здешних телефонов. Здесь ошибка стоила бы
// обратного: такой снимок никогда бы не удалился и остался в хранилище навсегда.
check('пробел в имени', imageStoragePath('properties/uid/my photo.webp'), 'properties/uid/my photo.webp');
check('кириллица', imageStoragePath('properties/uid/фото.jpg'), 'properties/uid/фото.jpg');
check('азербайджанские буквы', imageStoragePath('properties/uid/şəkil.jpg'), 'properties/uid/şəkil.jpg');
check(
  'пробел, закодированный в адресе прокси',
  imageStoragePath('/api/images/properties/uid/my%20photo.webp'),
  'properties/uid/my photo.webp'
);
check('нулевой байт в пути', imageStoragePath('properties/uid/a\u0000b.webp'), null);

console.log('\n=== 3. Хозяин папки ===');
check('папка своя — удалять можно', ownedImagePath(`/api/images/${PATH}`, OWNER), {kind: 'ok', path: PATH});
check(
  'папка ЧУЖАЯ — не трогаем',
  ownedImagePath(`/api/images/${PATH}`, STRANGER),
  {kind: 'foreign', path: PATH, folder: OWNER}
);
check(
  'хозяин неизвестен — тоже не трогаем',
  ownedImagePath(`/api/images/${PATH}`, ''),
  {kind: 'foreign', path: PATH, folder: OWNER}
);
check(
  'адрес не разобрался — отдельный исход, не «нечего удалять»',
  ownedImagePath('https://example.com/photo.jpg', OWNER),
  {kind: 'unparsed', source: 'https://example.com/photo.jpg'}
);

console.log('\n=== 4. Нападение из аудита (пункт 2) ===');
// Человек вписывает в СВОЁ объявление адрес чужого снимка и ждёт уборку.
const victim = `properties/${STRANGER}/1700000001_victim.webp`;
check(
  'чужой снимок, названный своим, не удаляется',
  ownedImagePath(`https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(victim)}?alt=media`, OWNER),
  {kind: 'foreign', path: victim, folder: STRANGER}
);

console.log('\n=== 5. Аватары ===');
const avatar = `avatars/${OWNER}/face.webp`;
check('свой аватар', ownedImagePath(avatar, OWNER), {kind: 'ok', path: avatar});
check('чужой аватар', ownedImagePath(avatar, STRANGER), {kind: 'foreign', path: avatar, folder: OWNER});

console.log('\n=== 6. Чья папка ===');
check('папка из пути', folderOwner(PATH), OWNER);
check('путь без папки', folderOwner('properties/'), '');

console.log(failed === 0 ? '\nВСЁ СОШЛОСЬ' : `\nНЕ СОШЛОСЬ: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
