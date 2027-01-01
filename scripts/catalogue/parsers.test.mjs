// node --test scripts/catalogue/parsers.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { listingParsers, nikeRecord, verifyProductPage, verifyNike } from './parsers.mjs'
import { mergeRecords, pruneRecords } from './seed-store.mjs'

const ld = obj => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`
const group = (offers) => ld({ '@type': 'ProductGroup', name: 'Boot', hasVariant: offers.map(([url, price, av, cur = 'CAD']) => ({ '@type': 'Product', offers: { '@type': 'Offer', url, price, priceCurrency: cur, availability: `https://schema.org/${av}` } })) })
const rec = { brand: 'Columbia', currency: 'CAD', price: 160, productUrl: 'https://www.columbiasportswear.ca/en/p/boot-1594731.html?color=014', imageUrl: 'x' }

test('product check reads only the offers for the record’s own colour', () => {
  const html = group([['https://x/boot.html?color=217&size=10', '96.00', 'InStock'], ['https://x/boot.html?color=014&size=10', '150.00', 'InStock'], ['https://x/boot.html?color=014&size=11', '150.00', 'OutOfStock']])
  assert.deepEqual(verifyProductPage(rec, html, 200), { status: 'ok', price: 150, currency: 'CAD' })
})

test('sold out, gone and unknown are told apart, and only proof changes anything', () => {
  assert.equal(verifyProductPage(rec, group([['https://x/boot.html?color=014&size=10', '150', 'OutOfStock']]), 200).status, 'soldout')
  assert.equal(verifyProductPage(rec, group([['https://x/boot.html?color=217&size=10', '96', 'InStock']]), 200).status, 'gone')
  assert.equal(verifyProductPage(rec, '<html>Access denied</html>', 403).status, 'unknown')
  assert.equal(verifyProductPage(rec, '<html>no data</html>', 200).status, 'unknown')
  assert.equal(verifyProductPage(rec, '', 404).status, 'gone')
})

test('offers without any availability are unknown, not sold out', () => {
  const html = ld({ '@type': 'Product', offers: { '@type': 'Offer', url: 'https://x/boot.html?color=014', price: '150', priceCurrency: 'CAD' } })
  assert.equal(verifyProductPage(rec, html, 200).status, 'unknown')
})

test('a price in another currency than the record is never applied', () => {
  const v = verifyProductPage(rec, group([['https://x/boot.html?color=014&size=10', '130', 'InStock', 'USD']]), 200)
  assert.equal(v.status, 'ok')
  assert.equal(v.price, undefined)
})

test('H&M colours are matched by article number', () => {
  const hm = { brand: 'H&M', currency: 'CAD', price: 34.99, productUrl: 'https://www2.hm.com/en_ca/productpage.1289456022.html', imageUrl: 'x' }
  const html = ld({ '@type': 'ProductGroup', hasVariant: [
    { '@type': 'Product', offers: { '@type': 'Offer', url: 'https://www2.hm.com/en_ca/productpage.1289456001.html', price: 13.99, priceCurrency: 'CAD', availability: 'https://schema.org/InStock' } },
    { '@type': 'Product', offers: { '@type': 'Offer', url: 'https://www2.hm.com/en_ca/productpage.1289456022.html', price: 29.99, priceCurrency: 'CAD', availability: 'https://schema.org/InStock' } }] })
  assert.deepEqual(verifyProductPage(hm, html, 200), { status: 'ok', price: 29.99, currency: 'CAD' })
})

test('Nike provider verdicts', () => {
  const nike = { currency: 'USD', productUrl: 'https://www.nike.com/t/stride-OA8tPWfZ/IF2088-506' }
  assert.deepEqual(verifyNike(nike, { available: true, style_color: 'IF2088-506', price: { current: 63.97, currency: 'USD' } }), { status: 'ok', price: 63.97, currency: 'USD' })
  assert.equal(verifyNike(nike, { available: false, style_color: 'IF2088-506' }).status, 'soldout')
  assert.equal(verifyNike(nike, { available: true, style_color: 'OTHER-1' }).status, 'unknown')
})

test('UNIQLO tiles: department label, price from the link label, photo must carry colour and product code', () => {
  const tile = (colour, img, dept = 'MEN, XS-XXL') => `<a class="x" href="https://www.uniqlo.com/ca/en/products/E486928-000/00?colorDisplayCode=${colour}" aria-label="HEATTECH Tights, CA $ 19.90, Online Exclusive"><img src="https://image.uniqlo.com/UQ/ST3/WesternCommon/imagesgoods/486928/item/${img}_3x4.jpg?width=300"><span>${dept}</span></a>`
  const ok = listingParsers.uniqlo(tile('08', 'goods_08_486928'))
  assert.equal(ok.length, 1)
  assert.equal(ok[0].price, 19.9)
  assert.equal(ok[0].gender, 'men')
  assert.equal(listingParsers.uniqlo(tile('08', 'goods_09_486928')).length, 0)
  assert.equal(listingParsers.uniqlo(tile('08', 'goods_08_486928', 'KIDS, 110-160')).length, 0)
})

test('merging a fresh capture refreshes the record, keeps curation fields, clears sold-out, adds new pieces', () => {
  const existing = [{ id: 'a', productUrl: 'https://x/a', imageUrl: 'i', price: 10, gender: 'men', checkedAt: '2026-10-01', details: 'curated', unavailableSince: '2026-10-20' }]
  const fresh = [{ id: 'a2', productUrl: 'https://x/A', imageUrl: 'j', price: 12, gender: 'men' }, { id: 'b', productUrl: 'https://x/b', imageUrl: 'k', price: 5, gender: 'women' }]
  const { records, added, updated } = mergeRecords(existing, fresh, '2026-11-06')
  assert.equal(added, 1); assert.equal(updated, 1)
  assert.deepEqual(records[0], { id: 'a', productUrl: 'https://x/A', imageUrl: 'j', price: 12, gender: 'men', checkedAt: '2026-11-06', details: 'curated' })
  assert.equal(records[1].checkedAt, '2026-11-06')
})

test('housekeeping drops records unconfirmed for 60 days and sold out for 30', () => {
  const kept = pruneRecords([{ checkedAt: '2026-09-01' }, { checkedAt: '2026-10-01', unavailableSince: '2026-10-01' }, { checkedAt: '2026-10-01' }], '2026-11-06')
  assert.deepEqual(kept, [{ checkedAt: '2026-10-01' }])
})

test('PVH tiles (Calvin Klein, Tommy): photo must carry the style and colour code, one price only', () => {
  const attr = p => JSON.stringify({ product: p }).replace(/"/g, '&quot;')
  const tile = (pid, img, prices) => `<div class="product" data-pid="${pid}" data-category="{&quot;product_master_category&quot;:&quot;men:underwear&quot;}" data-product-image-attr="${attr({ url: `/en/men/underwear/trunk/${pid}.html?journey=x`, available: true, images: [{ absURL: img, alt: 'Cotton Trunk, Black' }] })}">${prices.map(v => `<span class="sales"> <span class="value" content="${v}">$${v}</span>`).join('')}</div>`
  const img = 'https://calvinklein.scene7.com/is/image/CalvinKlein/'
  const html = tile('NB1897-001', `${img}NB1897_001_main`, ['42.00']) + tile('NB2000-100', `${img}NB1897_001_main`, ['30.00']) + tile('NB3000-100', `${img}NB3000_100_main`, ['30.00', '20.00'])
  const out = listingParsers.calvinklein(html)
  assert.equal(out.length, 1)
  assert.deepEqual([out[0].name, out[0].price, out[0].gender, out[0].productUrl, out[0].imageUrl], ['Cotton Trunk — Black', 42, 'men', 'https://www.calvinklein.ca/en/men/underwear/trunk/NB1897-001.html?journey=x', `${img}NB1897_001_main`])
})

test('Mango tiles: that colour’s own link and photo, single price, gender from the link', () => {
  const tile = (code, col, imgCol, prices) => `<div data-slot="${code}:${col}"><div aria-label="Images of Wool coat in Black colour"><meta content="https://media.mango.com/is/image/punto/${code}-${imgCol}-002"></div><a href="https://shop.mango.com/ca/en/p/women/coats/coats/wool-coat/${code}/${col}/00">x</a>${prices.map(p => `<span>$ ${p}</span>`).join('')}</div>`
  const out = listingParsers.mango(tile('37017807', '99', '99', ['379.99']) + tile('37017808', '99', '70', ['379.99']) + tile('37017809', '99', '99', ['379.99', '299.99']))
  assert.equal(out.length, 1)
  assert.deepEqual([out[0].id, out[0].name, out[0].gender, out[0].price], ['Mango-37017807-99', 'Wool coat — Black', 'women', 379.99])
})

test('Mango sale tiles: the labelled current price is used, never the struck-through one', () => {
  const html = `<div data-slot="37079115:99"><div aria-label="Images of Midi faux fur coat in Black colour"><meta content="https://media.mango.com/is/image/punto/37079115-99-002"></div><a href="https://shop.mango.com/ca/en/p/women/coats/coats/midi-faux-fur-coat/37079115/99/00">x</a><span>Initial price struck through [$ 349.99 ]</span><span>$ 349.99</span><span>Current price [$ 199.99 ]</span><span>$ 199.99</span></div>`
  assert.equal(listingParsers.mango(html)[0].price, 199.99)
})

test('Patagonia tiles: photo must carry style and colour code, one price, in stock, no kids', () => {
  const tile = ({ img = '85580_TLGR', min = '', av = 'InStock', name = "M's Durable Down Hoody", slug = 'mens-durable-down-hoody' } = {}) => `<product-tile-simple orientation="vertical" name="${name}" alt="${name} - Treeline Green (TLGR)" url="https://www.patagonia.ca/product/${slug}/85580.html" image="https://dis.patagonia.ca/dw/image/v2/x/images/hi-res/${img}.jpg?sw=256&amp;sh=256"><product-tile-pricing primary-category="Insulated Jackets" currency="CAD" sale-price="449.0" list-price="" sale-price-min="${min}" sale-price-max=""><meta itemprop="availability" content="${av}"></product-tile-pricing></product-tile-simple>`
  const out = listingParsers.patagonia(tile() + tile())
  assert.equal(out.length, 1)
  assert.deepEqual([out[0].id, out[0].name, out[0].gender, out[0].price], ['patagonia-85580-TLGR', 'Durable Down Hoody — Treeline Green', 'men', 449])
  for (const bad of [{ img: '85580_NENA' }, { min: '299.0' }, { av: 'OutOfStock' }, { name: "Kids' Durable Down Hoody", slug: 'kids-durable-down-hoody' }]) assert.equal(listingParsers.patagonia(tile(bad)).length, 0)
})

test('a footwear label’s toque is filed as a beanie, its boots stay boots', async () => {
  const { classify } = await import('./classify.mjs')
  assert.equal(classify('Blundstone Toque - Black', '', 'Blundstone'), 'beanie')
  assert.equal(classify('Blundstone 585 Chelsea Boot - Rustic Brown', '', 'Blundstone'), 'boots')
  assert.equal(classify('Original 500 - Stout Brown', '', 'Blundstone'), 'boots')
})

test('a "Chelsea" named on its own is a boot, but a Chelsea dress or tee keeps its garment', async () => {
  const { classify } = await import('./classify.mjs')
  assert.equal(classify("Men's Classic Chelsea - Peacoat Blue", 'Shoes', 'Vessi'), 'boots')
  assert.equal(classify("Women's Weekend Classic - Peacoat Blue", 'Shoes', 'Vessi'), 'walking-shoes')
  assert.equal(classify('Chelsea Midi Dress', 'Dresses', 'Faithfull the Brand'), 'dress')
  assert.equal(classify('Chelsea Tee', 'T-Shirts', 'Kotn'), 'tee')
})

test('retailer blazer departments, heeled shoes, racing shoes and non-garments', async () => {
  const { classify } = await import('./classify.mjs')
  assert.equal(classify('Slim-Fit Jacket', 'men blazerssuits blazers', 'H&M'), 'blazer')
  assert.equal(classify('Coated Jacket', 'men jacketscoats jackets', 'H&M'), 'light-jacket')
  assert.equal(classify('Buckled heeled shoes', 'HEELED SHOES', 'ZARA'), 'dress-shoes')
  assert.equal(classify("Nike Alphafly 4 Men's Road Racing Shoes", '', 'Nike'), null)
  assert.equal(classify("Nike Vomero 18 Men's Road Running Shoes", '', 'Nike'), 'walking-shoes')
  assert.equal(classify('Leather laptop sleeve', 'HAND BAG-RUCKSACK', 'ZARA'), null)
  assert.equal(classify('Nike City Knit Hood', '', 'Nike'), null)
  assert.equal(classify('CloudKnit Hoodie', '', 'Outdoor Voices'), 'warm-knit')
})

test('Nike: single-sport gear and team merchandise are skipped, everyday pieces kept', () => {
  const row = (title, subtitle) => nikeRecord({ url: 'x/AB1234-001', title, subtitle, color: 'Black', price: 50, img: 'i.png' })
  assert.equal(row('Green Bay Packers Primetime', "Men's Nike NFL Cuffed Beanie"), null)
  assert.equal(row('Nike', 'Volleyball Backpack (32L)'), null)
  assert.ok(row('Nike Heritage', 'Backpack 2.0 (23L)'))
})

test('columbia sale tiles take the labelled current price; ranges are still skipped', () => {
  const tile = (pid, col, prices) => `<a class="chakra-link product css-1" data-masterpid="${pid}" data-testid="product-tile" aria-label="View Women's Trail Shoe" href="https://www.columbiasportswear.ca/en/p/womens-trail-shoe-${pid}.html?color=${col}"><img src="https://media.columbia.com/i/columbia/${pid}_${col}_f_tt?w=173"></a><p>Women's Trail Shoe</p>${prices}`
  const sale = '<span>$ 160.00 CAD</span><span>current price $ 160.00 CAD</span><s>$ 200.00 CAD</s><span>original price $ 200.00 CAD</span>'
  const range = '<span>$ 90.00 CAD - $ 120.00 CAD</span><span>current price $ 90.00 CAD - $ 120.00 CAD</span>'
  const out = listingParsers.columbia('<div>' + tile('2148911', '050', sale) + tile('2148912', '010', '<span>$ 150.00 CAD</span>') + tile('2148913', '010', range))
  assert.deepEqual(out.map(r => [r.productUrl.match(/(\d{7})/)[1], r.price]), [['2148911', 160], ['2148912', 150]])
})

test('lightweight and chore coats are light jackets; mesh and linen hoodies are light knits', async () => {
  const { classify } = await import('./classify.mjs')
  assert.equal(classify('Mens Lightweight Chore Coat - Stretch Cotton Twill - Black', 'Jackets', 'Andie'), 'light-jacket')
  assert.equal(classify('Wool Car Coat', 'Coats', 'ASKET'), 'coat')
  assert.equal(classify('Long Wool Coat', 'Coats', 'ZARA'), 'coat')
  assert.equal(classify('Tech Linen Hoodie', 'Sweatshirts', 'Mack Weldon'), 'knit')
  assert.equal(classify('Hooded mesh sweatshirt', 'Sweatshirts', 'Shan'), 'knit')
  assert.equal(classify('Cashmere Hoodie', 'Sweaters', 'Naadam'), 'warm-knit')
  assert.equal(classify('Fleece Hoodie', 'Sweatshirts', 'Reigning Champ'), 'warm-knit')
})
