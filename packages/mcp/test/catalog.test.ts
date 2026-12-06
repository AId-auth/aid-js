import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl, browseStore, detectPlatform, fetchRobots, parseAidCatalog, parseDeliveryOptions, parseShopifyProducts, parseShopifySuggest, parseVtex, parseWoo, productsFromJsonLd, readText, searchUrlFromJsonLd } from '../src/catalog.ts';

test('browse_store corta si el cliente ya se fue o se cumplió el plazo, sin abrir el navegador', async () => {
  await assert.rejects(browseStore('https://1.1.1.1', undefined, AbortSignal.abort()), /tardó/);
});

test('readText corta las respuestas de más de 8 MB, pero deja pasar el buscador de VTEX', async () => {
  assert.equal((await readText(new Response('x'.repeat(3 * 1024 * 1024)))).length, 3 * 1024 * 1024);
  await assert.rejects(readText(new Response('x'.repeat(8 * 1024 * 1024 + 1))), /8 MB/);
});

test('tienda con Aid: trae el id y filtra la búsqueda sin importar tildes', () => {
  const origin = 'https://tienda-demo.cl';
  const data = [
    { id: 'ruta', name: 'Ruta Gris piedra', price: 39990, description: 'Zapatilla de ciudad. Talla 42.', image_url: '' },
    { id: 'calcetines', name: 'Calcetines Pack de 3', price: 9990, description: 'Algodón.', image_url: '' },
  ];
  assert.deepEqual(parseAidCatalog(data, origin, 'zapatilla'), [{ id: 'ruta', name: 'Ruta Gris piedra', price: 39990, currency: 'CLP', url: origin, available: null, description: 'Zapatilla de ciudad. Talla 42.' }]);
  assert.equal(parseAidCatalog(data, origin, 'algodon')?.[0].id, 'calcetines');
  assert.equal(parseAidCatalog(data, origin, 'televisor')?.length, 2, 'si nada calza, todo el catálogo');
  assert.equal(parseAidCatalog([], origin), null);
  assert.equal(parseAidCatalog({ products: [] }, origin), null);
  assert.equal(parseAidCatalog([{ id: 1, name: 'x', price: 1 }], origin), null);
});

test('tienda con Aid: formas de entrega recortadas, y si la ruta falla el catálogo llega igual', async () => {
  const long = 'x'.repeat(300);
  const many = parseDeliveryOptions({ options: Array(8).fill({ id: long, name: long, price: 3990, detail: long }) });
  assert.deepEqual(many?.[0], { id: 'x'.repeat(40), name: 'x'.repeat(60), price: 3990, detail: 'x'.repeat(200) });
  assert.equal(many?.length, 5);
  for (const bad of [{ options: [{ id: 'shipping', name: 'Envío', price: -1 }] }, { options: [{ id: 'shipping', name: 'Envío', price: 39.9 }] }, { options: [] }, '<html>']) {
    assert.equal(parseDeliveryOptions(bad), null, JSON.stringify(bad));
  }

  const realFetch = globalThis.fetch;
  const serve = (delivery: [number, unknown]) => {
    const routes: Record<string, [number, unknown]> = { '/': [200, '<div id="root"></div>'], '/api/products': [200, [{ id: 'ruta', name: 'Ruta', price: 39990 }]], '/api/aid/delivery': delivery };
    globalThis.fetch = (async (url: string) => {
      const [status, body] = routes[new URL(url).pathname];
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    }) as typeof fetch;
  };
  try {
    serve([200, { options: [{ id: 'pickup', name: 'Retiro en tienda', price: 0 }] }]);
    assert.deepEqual((await browseStore('https://1.1.1.1')).delivery_options, [{ id: 'pickup', name: 'Retiro en tienda', price: 0, detail: '' }]);
    serve([404, { error: 'no existe' }]);
    const out = await browseStore('https://1.1.1.1');
    assert.equal(out.products.length, 1);
    assert.ok(!('delivery_options' in out));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('AID_DEV_ALLOW_LOCALHOST deja abrir localhost, pero no el resto de la red interna', async () => {
  process.env.AID_DEV_ALLOW_LOCALHOST = '1';
  try {
    await assertPublicUrl('http://127.0.0.1:3100/');
    await assert.rejects(assertPublicUrl('http://10.0.0.5/'), /interna/);
  } finally {
    delete process.env.AID_DEV_ALLOW_LOCALHOST;
  }
  await assert.rejects(assertPublicUrl('http://127.0.0.1:3100/'), /interna/);
});

test('SearchAction: arma la URL de búsqueda que la tienda declara para Google', () => {
  // Rosen (Magento): target es un EntryPoint con urlTemplate, dentro de @graph.
  const rosen = '{"@graph":[{"@type":"WebSite","potentialAction":{"@type":"SearchAction","target":{"@type":"EntryPoint","urlTemplate":"https:\\/\\/www.rosen.cl\\/catalogsearch\\/result\\/?q={search_term_string}"}}}]}';
  assert.equal(searchUrlFromJsonLd(['{ roto', rosen], 'almohada viscoelástica'), 'https://www.rosen.cl/catalogsearch/result/?q=almohada%20viscoel%C3%A1stica');
  // Falabella: target es un texto y potentialAction viene en una lista.
  const falabella = JSON.stringify({ '@type': 'WebSite', potentialAction: [{ '@type': 'SearchAction', target: 'https://www.falabella.com/falabella-cl/search/?Ntt={search_term_string}' }] });
  assert.equal(searchUrlFromJsonLd([falabella], 'televisor'), 'https://www.falabella.com/falabella-cl/search/?Ntt=televisor');
  assert.equal(searchUrlFromJsonLd([JSON.stringify({ '@type': 'Organization' })], 'tv'), null);
});

test('rechaza direcciones que no son http o https, como archivos del servidor', async () => {
  await assert.rejects(browseStore('file:///etc/passwd'), /http o https/);
});

test('rechaza direcciones internas y deja pasar las públicas', async () => {
  for (const url of [
    'http://localhost:3000/debug', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[fd12::1]/', 'http://[::ffff:127.0.0.1]/',
  ]) {
    await assert.rejects(assertPublicUrl(url), /interna/, url);
  }
  await assertPublicUrl('https://1.1.1.1/');
});

test('detecta la plataforma por headers o HTML', () => {
  assert.equal(detectPlatform(new Headers({ 'x-vtex-router-version': '9' }), ''), 'vtex');
  // Sokobox es Shopify pero su HTML también menciona "vtex": manda el header, no el texto.
  assert.equal(detectPlatform(new Headers(), '<script src="//cdn.shopify.com/x.js"></script> vtex'), 'shopify');
  assert.equal(detectPlatform(new Headers(), '<link href="https://x.cl/wp-json/">'), 'woocommerce');
  assert.equal(detectPlatform(new Headers(), '<div id="root"></div>'), null);
});

test('VTEX: precio de la primera oferta y stock en cualquier talla', () => {
  const [p] = parseVtex([{
    productName: 'Nike SB Code 58', link: 'https://www.nike.cl/ib0108-001-nike-sb-code-58/p',
    items: [
      { sellers: [{ commertialOffer: { Price: 96990.0, AvailableQuantity: 0 } }] },
      { sellers: [{ commertialOffer: { Price: 96990.0, AvailableQuantity: 3 } }] },
    ],
  }]);
  assert.deepEqual(p, { name: 'Nike SB Code 58', price: 96990, currency: 'CLP', url: 'https://www.nike.cl/ib0108-001-nike-sb-code-58/p', available: true });
});

test('Shopify: búsqueda y catálogo completo', () => {
  const origin = 'https://sokobox.cl';
  const [s] = parseShopifySuggest({ resources: { results: { products: [
    { title: 'Madeca Cream Hydra Calming', price: '25900.00', url: '/products/madeca?_pos=1', available: true },
  ] } } }, origin);
  assert.deepEqual(s, { name: 'Madeca Cream Hydra Calming', price: 25900, currency: 'CLP', url: 'https://sokobox.cl/products/madeca?_pos=1', available: true });

  const [p] = parseShopifyProducts({ products: [
    { title: 'Collagen Jelly Cream', handle: 'collagen-jelly-cream', variants: [{ price: '35900', available: false }, { price: '35900', available: true }] },
  ] }, origin);
  assert.deepEqual(p, { name: 'Collagen Jelly Cream', price: 35900, currency: 'CLP', url: 'https://sokobox.cl/products/collagen-jelly-cream', available: true });
});

test('WooCommerce: el precio viene en unidades menores', () => {
  const [p] = parseWoo([{
    name: 'Curaprox Cepillo Dental 5460 Ultra Soft', permalink: 'https://www.ecofarmacias.cl/producto/curaprox/',
    prices: { price: '498000', currency_minor_unit: 2 }, is_in_stock: true,
  }]);
  assert.equal(p.price, 4980);
  assert.equal(p.available, true);
});

test('JSON-LD: Product suelto, @graph e ItemList; ignora bloques rotos y sin precio', () => {
  const blocks = [
    '{ roto',
    JSON.stringify({ '@type': 'Product', name: 'Cepillo A', offers: { price: '2990', availability: 'https://schema.org/InStock' } }),
    JSON.stringify({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['Product'], name: 'Cepillo B', url: '/p/b', offers: [{ lowPrice: 1990, availability: 'OutOfStock' }] }] }),
    JSON.stringify({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: { '@type': 'Product', name: 'Cepillo C', offers: { price: 990 } } }, { '@type': 'ListItem', url: '/sin-precio' }] }),
  ];
  assert.deepEqual(productsFromJsonLd(blocks, 'https://tienda.cl/busqueda?q=cepillo'), [
    { name: 'Cepillo A', price: 2990, currency: 'CLP', url: 'https://tienda.cl/busqueda?q=cepillo', available: true },
    { name: 'Cepillo B', price: 1990, currency: 'CLP', url: 'https://tienda.cl/p/b', available: false },
    { name: 'Cepillo C', price: 990, currency: 'CLP', url: 'https://tienda.cl/busqueda?q=cepillo', available: null },
  ]);
});

test('robots.txt según RFC 9309: 4xx sin reglas, 5xx o sin respuesta prohíbe todo', async () => {
  const realFetch = globalThis.fetch;
  const robotsUrl = 'https://1.1.1.1/robots.txt';
  const page = 'https://1.1.1.1/buscar?q=cepillo';
  const serve = (status: number, body = '') => { globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch; };
  try {
    serve(404);
    assert.equal((await fetchRobots(robotsUrl)).isAllowed(page, 'AidBot'), true);
    serve(503);
    assert.equal((await fetchRobots(robotsUrl)).isAllowed(page, 'AidBot'), false);
    serve(200, 'User-agent: *\nDisallow: /buscar');
    assert.equal((await fetchRobots(robotsUrl)).isAllowed(page, 'AidBot'), false);
    globalThis.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    assert.equal((await fetchRobots(robotsUrl)).isAllowed(page, 'AidBot'), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('se descartan productos sin precio, para que el agente no los crea gratis', () => {
  assert.deepEqual(parseVtex([{ productName: 'Sin oferta', link: 'https://x.cl/p', items: [{ sellers: [{ commertialOffer: { Price: 0, AvailableQuantity: 0 } }] }] }]), []);
  assert.deepEqual(parseShopifyProducts({ products: [{ title: 'Sin variantes', handle: 'x', variants: [] }] }, 'https://x.cl'), []);
});
