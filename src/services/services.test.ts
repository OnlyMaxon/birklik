import { describe, it, expect } from 'vitest'
import { validatePropertyImage, validateAvatar, validateMultipleFiles, rejectedFiles } from './file-validation'

// Тесты про pagination-helper убраны вместе с самим модулем: он не вызывался
// ниоткуда, а его сортировка по `premiumExpiresAt` при оживлении выбросила бы из
// выдачи все объявления без этого поля. Бессмысленной проверки «Service
// Integration», сравнивавшей длины двух литералов, тоже больше нет.

describe('Проверка файлов', () => {
  describe('фотография объявления', () => {
    it('принимает JPEG', () => {
      const file = new File(['content'], 'test.jpg', { type: 'image/jpeg' })
      expect(validatePropertyImage(file).valid).toBe(true)
    })

    it('отклоняет неподходящий тип', () => {
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      const result = validatePropertyImage(file)
      expect(result.valid).toBe(false)
      expect(result.error).toBeDefined()
    })

    it('принимает HEIC с айфона', () => {
      // Разбор 22.12.2026: `image/heic` не входил в список, и человек двадцать
      // раз подряд получил отказ на подаче с 18–19 снимками. Исходник всё равно
      // пересобирается в webp, поэтому его формат сам по себе ничего не решает.
      for (const type of ['image/heic', 'image/heif']) {
        expect(validatePropertyImage(new File(['x'], 'IMG_0001.HEIC', { type })).valid).toBe(true)
      }
    })

    it('отклоняет файл тяжелее 25 МБ', () => {
      // Предел подняли с десяти: iOS, перекодируя снимок с камеры на 48 Мпикс,
      // выдаёт JPEG на 10–20 МБ, и прежние десять отвергали законную фотографию.
      const file = new File([new ArrayBuffer(26 * 1024 * 1024)], 'large.jpg', { type: 'image/jpeg' })
      expect(validatePropertyImage(file).valid).toBe(false)
    })

    it('пропускает перекодированный айфоном снимок на 12 МБ', () => {
      const file = new File([new ArrayBuffer(12 * 1024 * 1024)], 'IMG_0001.jpg', { type: 'image/jpeg' })
      expect(validatePropertyImage(file).valid).toBe(true)
    })

    it('называет машинный код причины и имя файла', () => {
      // По коду интерфейс выбирает перевод, по имени человек понимает, какой
      // файл убрать. Без этого он видел только «не удалось создать объявление».
      const result = validatePropertyImage(new File(['x'], 'notes.txt', { type: 'text/plain' }))
      expect(result.reason).toBe('type')
      expect(result.fileName).toBe('notes.txt')
    })

    it('принимает кириллицу и азербайджанские буквы в имени', () => {
      // Прежнее правило требовало только латиницу и отвергло бы оба имени.
      // Пока проверка не вызывалась, это не всплывало; теперь она на пути загрузки.
      for (const name of ['фото.jpg', 'şəkil.jpg', 'Mərdəkan həyət evi.jpg']) {
        expect(validatePropertyImage(new File(['x'], name, { type: 'image/jpeg' })).valid).toBe(true)
      }
    })

    it('принимает пробелы и дефисы в имени', () => {
      for (const name of ['my photo.jpg', 'photo-1.jpg']) {
        expect(validatePropertyImage(new File(['x'], name, { type: 'image/jpeg' })).valid).toBe(true)
      }
    })

    it('отклоняет разделители пути и переход на уровень выше', () => {
      for (const name of ['../secret.jpg', 'dir/photo.jpg', 'dir\\photo.jpg']) {
        expect(validatePropertyImage(new File(['x'], name, { type: 'image/jpeg' })).valid).toBe(false)
      }
    })

    it('отклоняет управляющий символ в имени', () => {
      const name = `photo${String.fromCharCode(0)}.jpg`
      expect(validatePropertyImage(new File(['x'], name, { type: 'image/jpeg' })).valid).toBe(false)
    })
  })

  describe('аватар', () => {
    it('принимает PNG', () => {
      const file = new File(['content'], 'avatar.png', { type: 'image/png' })
      expect(validateAvatar(file).valid).toBe(true)
    })

    it('держит тот же предел, что и фотография объявления', () => {
      // Прежде здесь было вдвое строже — пять мегабайт. Аватар приходит из той
      // же плёнки и той же камеры и проходит через то же сжатие, так что
      // отдельная строгость отвергала бы ровно тот же перекодированный снимок.
      const ok = new File([new ArrayBuffer(6 * 1024 * 1024)], 'avatar.jpg', { type: 'image/jpeg' })
      expect(validateAvatar(ok).valid).toBe(true)

      const tooBig = new File([new ArrayBuffer(26 * 1024 * 1024)], 'avatar.jpg', { type: 'image/jpeg' })
      expect(validateAvatar(tooBig).valid).toBe(false)
    })
  })

  describe('пакетная проверка', () => {
    it('отклоняет пустой список', () => {
      const result = validateMultipleFiles([])
      expect(result.valid).toBe(false)
      expect(result.error).toContain('No files selected')
    })

    it('пропускает набор годных файлов', () => {
      const files = [
        new File(['content'], 'test1.jpg', { type: 'image/jpeg' }),
        new File(['content'], 'test2.png', { type: 'image/png' })
      ]
      expect(validateMultipleFiles(files).valid).toBe(true)
    })

    it('пропускает 25 фотографий подряд', () => {
      // Прежний общий лимит стоял на пяти файлах, а объявление допускает
      // 20 у Standard и VIP и 30 у Premium — законная загрузка в него упиралась.
      const files = Array.from({length: 25}, (_, i) =>
        new File([new ArrayBuffer(1024 * 1024)], `photo-${i}.jpg`, { type: 'image/jpeg' })
      )
      expect(validateMultipleFiles(files).valid).toBe(true)
    })

    it('отклоняет набор, если плох хотя бы один файл', () => {
      const files = [
        new File(['content'], 'ok.jpg', { type: 'image/jpeg' }),
        new File(['content'], 'bad.txt', { type: 'text/plain' })
      ]
      expect(validateMultipleFiles(files).valid).toBe(false)
    })

    it('перечисляет ВСЕ негодные файлы, а не первый', () => {
      // 22.12 негодны были все девятнадцать снимков сразу. Сообщение про один
      // файл отправило бы человека по кругу девятнадцать раз.
      const files = [
        new File(['content'], 'ok.jpg', { type: 'image/jpeg' }),
        new File(['content'], 'bad1.txt', { type: 'text/plain' }),
        new File(['content'], 'bad2.pdf', { type: 'application/pdf' })
      ]
      const bad = rejectedFiles(files)
      expect(bad).toHaveLength(2)
      expect(bad.map(result => result.fileName)).toEqual(['bad1.txt', 'bad2.pdf'])
    })
  })
})
