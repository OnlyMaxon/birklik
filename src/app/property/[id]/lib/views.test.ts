import {describe, expect, it} from 'vitest'
import {shouldCountView} from './views'

/**
 * Кого считать просмотром.
 *
 * ⚠️ Смысл проверки — в отказах, а не в согласиях. Счётчик писал в документ
 * объявления на КАЖДЫЙ показ, включая обходы роботов и заходы самого хозяина,
 * который правит своё объявление. Firestore держит около записи в секунду на
 * документ. Пункт 28 аудита 2026-12-24.
 */
describe('shouldCountView', () => {
  const CHROME =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

  it('человека считает', () => {
    expect(shouldCountView({userAgent: CHROME})).toBe(true)
    expect(shouldCountView({userAgent: IPHONE})).toBe(true)
  })

  it('пустую строку обозревателя считает человеком', () => {
    // Не угадали — посчитали лишний просмотр, то есть ровно как было раньше.
    // Промолчать тут хуже: так потерялись бы настоящие люди.
    expect(shouldCountView({})).toBe(true)
    expect(shouldCountView({userAgent: null})).toBe(true)
    expect(shouldCountView({userAgent: ''})).toBe(true)
  })

  it('роботов не считает', () => {
    const robots = [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
      'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
      'facebookexternalhit/1.1',
      'TelegramBot (like TwitterBot)',
      'WhatsApp/2.23.20.0',
      'python-requests/2.31.0',
      'curl/8.4.0'
    ]
    for (const agent of robots) {
      expect(shouldCountView({userAgent: agent}), agent).toBe(false)
    }
  })

  it('ХОЗЯИНА объявления не считает, даже из обычного обозревателя', () => {
    // Он открывает своё чаще всех: правит текст, проверяет снимки. Раньше он сам
    // себе и накручивал число, по которому судит об интересе.
    expect(shouldCountView({userAgent: CHROME, isOwner: true})).toBe(false)
  })

  it('модератора не считает', () => {
    expect(shouldCountView({userAgent: CHROME, isModerator: true})).toBe(false)
  })

  it('не принимает обычное слово за робота', () => {
    // ⚠️ Эта проверка нашла настоящую ошибку при написании: простое вхождение
    // «bot» отменяло просмотр у любого, в чьей строке обозревателя оно есть
    // внутри обычного слова. Теперь ищется «bot, за которым НЕ буква».
    expect(shouldCountView({userAgent: 'Mozilla/5.0 Botanika Browser/1.0'})).toBe(true)
    expect(shouldCountView({userAgent: 'Mozilla/5.0 Abbott/2.0'})).toBe(true)
  })

  it('и всё-таки ловит робота, чьё имя кончается на bot', () => {
    expect(shouldCountView({userAgent: 'Mozilla/5.0 (compatible; DotBot/1.2)'})).toBe(false)
    expect(shouldCountView({userAgent: 'SomeBot'})).toBe(false)
  })
})
