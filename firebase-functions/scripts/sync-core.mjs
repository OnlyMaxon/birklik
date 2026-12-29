/**
 * Переносит общие помощники из `core/src` в `firebase-functions/src/generated`.
 *
 * ## Зачем
 *
 * Функции разворачиваются отдельным пакетом со своими зависимостями, и ядра там
 * нет: `@birklik/core` им не ввезти. Поэтому каждое общее правило было
 * переписано рядом руками — действует ли платный тариф, стоит ли объявление на
 * витрине, бакинская граница месяца, пакеты подъёма, разбор адреса снимка.
 * Каждая копия честно помечена «⚠️ Копия», то есть про опасность знали, но
 * обойти её было нечем. Пункт 32 аудита 2026-12-24.
 *
 * ⚠️ Цена за это УЖЕ заплачена дважды. Разбор адресов снимка разошёлся между
 * копиями — и уборка снесла 49 живых фотографий 2026-08-09. А расхождение
 * правила о последнем дне тарифа (пункт 7 того же аудита) — прямое следствие
 * того же: правило правили в одном месте и не правили в другом.
 *
 * ## Что здесь происходит
 *
 * Копия остаётся — но становится ПОРОЖДАЕМОЙ. Разойтись с подлинником она уже
 * не может: файлы переписываются на каждой сборке, а `--check` падает, если в
 * `src/generated` лежит что-то отличное от ядра.
 *
 * ⚠️ Строение ядра СОХРАНЯЕТСЯ (`types/`, `utils/`, `data/`), и это не
 * прихоть: внутри помощников стоят относительные ввозы вроде `../types`, и
 * разложи мы файлы плоско — пришлось бы править их содержимое. Правленая копия
 * перестала бы быть копией, а вместе с этим пропал бы весь смысл затеи.
 *
 * ⚠️ Типы переносятся целиком, хотя нужен из них один `Property`. Они
 * стираются при сборке и ничего не весят, а выбирать нужные пришлось бы
 * вручную — то есть снова держать в голове связь, которую мы и убираем.
 *
 * Запуск:
 *   node scripts/sync-core.mjs           -- перенести
 *   node scripts/sync-core.mjs --check   -- только сверить, ничего не писать
 */
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const functions = join(here, '..')
const core = join(functions, '..', 'core', 'src')
const out = join(functions, 'src', 'generated')

/**
 * Что переносим.
 *
 * ⚠️ Список нарочно ЗАКРЫТЫЙ, а не «всё подряд из utils». Переносить можно
 * только чистые правила: ни обращений к сети, ни к браузеру, ни к Firebase.
 * Утащи сюда что-нибудь с `fetch` или `window` — и функции сломаются уже при
 * сборке, а не в бою, но искать причину будут здесь.
 */
const FILES = [
  ['types', null], // папка целиком: это только типы, они стираются
  ['utils/premium-helper.ts', 'действует ли платный тариф'],
  ['utils/display.ts', 'стоит ли объявление на витрине'],
  ['utils/months.ts', 'бакинская граница месяца'],
  ['utils/images.ts', 'разбор адреса снимка'],
  ['data/pricing.ts', 'цены, пакеты подъёма и пределы снимков']
]

const HEADER = `// ⚠️⚠️ ПОРОЖДАЁМЫЙ ФАЙЛ. Руками не править — правки затрёт сборка.
//
// Подлинник: core/src/{path}
// Переносит: firebase-functions/scripts/sync-core.mjs (зовётся из \`pnpm build\`)
//
// Функции разворачиваются отдельным пакетом, ядра в нём нет, и ввезти
// \`@birklik/core\` они не могут. Раньше эти правила переписывались здесь руками
// и расходились с подлинником — так уборка снесла 49 живых фотографий
// 2026-08-09. Теперь копия порождается, и разойтись ей не с чем.

`

const digest = text => createHash('sha256').update(text).digest('hex')

/**
 * Концы строк — всегда LF, независимо от того, как гит выдал подлинник.
 *
 * ⚠️ Без этого сторож расхождения кричал бы попусту. У репозитория
 * `core.autocrlf` настроен по-виндовому: в рабочую копию файлы приезжают с
 * CRLF, а порождались они здесь с LF — и `--check` объявлял расхождением
 * РАЗНИЦУ В НЕВИДИМЫХ СИМВОЛАХ. Поймано 29.12.2026 сразу после первого
 * настоящего `reset --hard` в подмодуле: четыре файла из десяти разошлись, и
 * ни один — по содержанию.
 *
 * Хуже самой ошибки то, чем она грозила: сторож, который врёт, перестают
 * читать. А он поставлен ловить настоящее расхождение правил, из-за которого
 * однажды снесли 49 живых фотографий.
 */
const normalize = text => text.split('\r\n').join('\n')

/** Все .ts-файлы по пути: либо один файл, либо всё дерево папки. */
function sources(entry) {
  const full = join(core, entry)
  if (!existsSync(full)) {
    console.error(`НЕ НАЙДЕН подлинник: core/src/${entry}`)
    process.exit(1)
  }
  if (statSync(full).isFile()) return [entry]

  const found = []
  const walk = directory => {
    for (const item of readdirSync(join(core, directory), {withFileTypes: true})) {
      const next = `${directory}/${item.name}`
      if (item.isDirectory()) walk(next)
      else if (item.name.endsWith('.ts') && !item.name.endsWith('.test.ts')) found.push(next)
    }
  }
  walk(entry)
  return found
}

const check = process.argv.includes('--check')
const wanted = new Map()

for (const [entry] of FILES) {
  for (const file of sources(entry)) {
    const text = normalize(readFileSync(join(core, file), 'utf8'))
    wanted.set(file, HEADER.replace('{path}', file) + text)
  }
}

if (check) {
  let drifted = 0
  for (const [file, text] of wanted) {
    const target = join(out, file)
    if (!existsSync(target)) {
      console.error(`НЕТ переноса: src/generated/${file}`)
      drifted += 1
      continue
    }
    if (digest(normalize(readFileSync(target, 'utf8'))) !== digest(text)) {
      console.error(`РАЗОШЛОСЬ с ядром: src/generated/${file}`)
      drifted += 1
    }
  }
  if (drifted > 0) {
    console.error(`\nРасхождений: ${drifted}. Запусти \`pnpm core:sync\`.`)
    process.exit(1)
  }
  console.log(`Перенос совпадает с ядром: ${wanted.size} файл(ов).`)
  process.exit(0)
}

// ⚠️ Папка стирается целиком. Файл, убранный из ядра, обязан исчезнуть и здесь —
// иначе забытая копия продолжит собираться и однажды станет единственной.
rmSync(out, {recursive: true, force: true})
for (const [file, text] of wanted) {
  const target = join(out, file)
  mkdirSync(dirname(target), {recursive: true})
  writeFileSync(target, text)
}

console.log(`Перенесено из ядра: ${wanted.size} файл(ов) в src/generated`)
for (const [entry, why] of FILES) {
  if (why) console.log(`  ${entry} — ${why}`)
}
