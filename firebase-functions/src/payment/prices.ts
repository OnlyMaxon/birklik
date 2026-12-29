/**
 * Прейскурант площадки манатами — для функций.
 *
 * ⚠️ Числа БОЛЬШЕ НЕ ПЕРЕПИСАНЫ руками. Прейскурант берётся из
 * `../generated/data/pricing`, а туда он попадает прямо из
 * `core/src/data/pricing.ts` на каждой сборке — `scripts/sync-core.mjs`.
 * Пункт 32 аудита 2026-12-24.
 *
 * ⚠️ Почему это было опаснее прочих копий: по этим числам банк берёт НАСТОЯЩИЕ
 * ДЕНЬГИ. Расхождение выглядело бы как «на экране одна сумма, списали другую», и
 * заметил бы его не журнал, а человек, у которого сняли лишнее. Прежняя шапка
 * честно требовала «меняя цену, править оба места» — требование, которое
 * держится только на памяти правящего.
 *
 * До 2026-11-12 копия лежала прямо в `azericard.ts`, и это было терпимо, пока
 * читал её один файл. Потом цену спросил ещё и счётчик выручки: у платежей
 * Google суммы нет вовсе, и взять её больше неоткуда. Этот файл остаётся — но
 * теперь он только ПЕРЕНАПРАВЛЯЕТ, а не повторяет.
 */

import {BOOST_PRODUCTS, PLAY_PRODUCTS} from './google-play';
import {BOOST_PRICES as CORE_BOOST_PRICES, TIER_CURRENCY, TIER_PRICES as CORE_TIER_PRICES} from '../generated/data/pricing';

/**
 * Цены платных тарифов манатами.
 *
 * ⚠️ Вид намеренно ослаблен до `Record<string, ...>`: сюда приходят строки из
 * базы и от магазина, а не выверенные значения из типа. Числа при этом те же
 * самые — объект передаётся как есть, не пересобирается.
 */
export const TIER_PRICES: Record<string, Record<string, number>> = CORE_TIER_PRICES;

/** Цены пакетов подъёма манатами. */
export const BOOST_PRICES: Record<number, number> = CORE_BOOST_PRICES;

/** Валюта площадки. Ею же считает Azericard — см. `CURRENCY` в `azericard.ts`. */
export const PLATFORM_CURRENCY = TIER_CURRENCY;

/**
 * Цена товара магазина манатами по его имени: `boost_3` → 5, `premium_30` → 55.
 *
 * ⚠️ Это НАША цена, а не та, что списал магазин. Нужна там, где магазин сумму
 * не сообщает: ответ Google по чеку цены не содержит вовсе. Для
 * азербайджанской витрины числа совпадают — цены в Play Console выставлены
 * манатами по этому же прейскуранту; для чужой витрины это оценка, и платёж,
 * посчитанный так, помечается `amountSource: 'pricelist'`.
 *
 * Имена товаров берём из таблиц, по которым работают обе кассы, а не отдельным
 * списком: четвёртая копия имён разошлась бы с Play Console молча.
 */
export function productPriceAzn(productId: string): number | undefined {
  const tier = PLAY_PRODUCTS[productId];
  if (tier) return TIER_PRICES[tier.tier]?.[tier.duration];

  const boost = BOOST_PRODUCTS[productId];
  if (boost) return BOOST_PRICES[boost.count];

  return undefined;
}
