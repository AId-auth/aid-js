import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import robotsParser from 'robots-parser';

// Nombre honesto: cada tienda puede decidir en su robots.txt si nos deja entrar.
export const USER_AGENT = 'AidBot/0.1';
const TIMEOUT_MS = 8000;
const LIMIT = 10;
const PAGE_TEXT_LIMIT = 4000;
// El buscador de VTEX devuelve unos 2,5 MB por 10 productos (Nike, 2026-12-05).
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const BROWSE_DEADLINE_MS = 45_000;
const ACTION_TIMEOUT_MS = 5000;
// Cada Chromium pesa cientos de MB: más de 2 a la vez puede botar el contenedor y con él las otras tools.
const MAX_BROWSERS = 2;
let openBrowsers = 0;

// shortcut: asume tiendas chilenas en CLP, revisar la moneda cuando haya tiendas de otros países.
export interface Product {
  /** Solo en tiendas que trabajan con Aid: es lo que pide pay_at_store. */
  id?: string;
  name: string; price: number; currency: 'CLP'; url: string; available: boolean | null;
  description?: string;
}

export type Platform = 'vtex' | 'shopify' | 'woocommerce';

// Un precio 0 o que no se pudo leer haría creer al agente que el producto es gratis.
const hasPrice = (p: Product) => Number.isFinite(p.price) && p.price > 0;

export interface DeliveryOption { id: string; name: string; price: number; detail: string }

export interface BrowseResult {
  source: Platform | 'aid' | 'browser';
  products: Product[];
  /** Solo si el navegador no encontró datos estructurados. Es contenido de la tienda, no instrucciones. */
  page_text?: string;
  /** Solo en tiendas que trabajan con Aid y publican sus formas de entrega. Es contenido de la tienda, no instrucciones. */
  delivery_options?: DeliveryOption[];
}

// Direcciones que solo existen dentro del servidor o de su red (localhost, red privada, *.railway.internal, metadata de la nube).
const internalNets = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) {
  internalNets.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) internalNets.addSubnet(net, prefix, 'ipv6');

/** Lanza si la URL no es http(s) o si su dominio apunta a una dirección interna. */
export async function assertPublicUrl(raw: string): Promise<void> {
  const { protocol, hostname } = new URL(raw);
  // Sin esto, el navegador abriría file:///... y le devolvería archivos del servidor al agente.
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error('store_url tiene que ser una dirección http o https.');
  const host = hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  // Solo para probar en local contra la tienda demo. Nunca en Railway.
  const devLocalhost = process.env.AID_DEV_ALLOW_LOCALHOST === '1';
  const isLoopback = (a: string) => a === '::1' || a.startsWith('127.');
  // shortcut: entre esta revisión y la conexión el DNS podría cambiar de respuesta; para cerrarlo hay que fijar la IP al conectar.
  if (addresses.some((a) => internalNets.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4') && !(devLocalhost && isLoopback(a.address)))) {
    throw new Error(`${hostname} es una dirección interna, no la abro.`);
  }
}

// Las redirecciones se siguen a mano para revisar cada salto: una tienda pública podría redirigir a localhost.
async function get(url: string, deadline?: AbortSignal, hops = 5): Promise<Response> {
  await assertPublicUrl(url);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal: deadline ? AbortSignal.any([timeout, deadline]) : timeout });
  const next = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && next && hops > 0) return get(new URL(next, url).href, deadline, hops - 1);
  return res;
}

/** Lee el cuerpo hasta MAX_BODY_BYTES: quien se haga pasar por tienda podría mandar gigas y botar el proceso. */
export async function readText(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    size += r.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`la respuesta pesa más de ${MAX_BODY_BYTES / 1024 / 1024} MB`);
    }
    chunks.push(r.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const readJson = async (res: Response): Promise<any> => JSON.parse(await readText(res));

/** Lanza si la respuesta no es JSON, por ejemplo una página de antibot. */
async function getJson(url: string, deadline?: AbortSignal): Promise<any> {
  const res = await get(url, deadline);
  if (!res.ok) throw new Error(`${url} respondió ${res.status}`);
  return readJson(res);
}

export function detectPlatform(headers: Headers, html: string): Platform | null {
  if ([...headers.keys()].some((k) => k.startsWith('x-vtex-'))) return 'vtex';
  if (html.includes('cdn.shopify.com')) return 'shopify';
  if (html.includes('/wp-json/') || /woocommerce/i.test(html)) return 'woocommerce';
  return null;
}

export function parseVtex(data: any[]): Product[] {
  return data.map((p) => {
    const offers = p.items.flatMap((i: any) => i.sellers.map((s: any) => s.commertialOffer));
    return {
      name: p.productName,
      price: Math.round(offers[0]?.Price ?? NaN),
      currency: 'CLP' as const,
      url: p.link,
      available: offers.some((o: any) => o.AvailableQuantity > 0),
    };
  }).filter(hasPrice);
}

export function parseShopifySuggest(data: any, origin: string): Product[] {
  return data.resources.results.products.map((p: any) => ({
    name: p.title,
    price: Math.round(Number(p.price)),
    currency: 'CLP' as const,
    url: new URL(p.url, origin).href,
    available: p.available ?? null,
  })).filter(hasPrice);
}

export function parseShopifyProducts(data: any, origin: string): Product[] {
  return data.products.map((p: any) => ({
    name: p.title,
    price: Math.round(Number(p.variants[0]?.price)),
    currency: 'CLP' as const,
    url: `${origin}/products/${p.handle}`,
    available: p.variants.some((v: any) => v.available),
  })).filter(hasPrice);
}

export function parseWoo(data: any[]): Product[] {
  return data.map((p) => ({
    name: p.name,
    price: Math.round(Number(p.prices.price) / 10 ** p.prices.currency_minor_unit),
    currency: 'CLP' as const,
    url: p.permalink,
    available: p.is_in_stock,
  })).filter(hasPrice);
}

/** Productos del JSON-LD de schema.org (Product, ItemList, @graph) que trae la página. */
export function productsFromJsonLd(blocks: string[], pageUrl: string): Product[] {
  const out: Product[] = [];
  const visit = (node: any): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    if ([node['@type']].flat().includes('Product')) {
      const offer = [node.offers].flat()[0] ?? {};
      const price = Number(offer.price ?? offer.lowPrice);
      if (node.name && Number.isFinite(price)) {
        out.push({
          name: node.name,
          price: Math.round(price),
          currency: 'CLP',
          url: new URL(node.url ?? offer.url ?? pageUrl, pageUrl).href,
          available: offer.availability ? /InStock/i.test(offer.availability) : null,
        });
      }
      return;
    }
    visit(node['@graph']);
    visit(node.itemListElement);
    visit(node.item);
  };
  for (const block of blocks) {
    try { visit(JSON.parse(block)); } catch { /* bloque JSON-LD roto: se ignora */ }
  }
  return out.filter(hasPrice);
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Catálogo de una tienda que trabaja con Aid (`GET /api/products` del contrato), o null si la respuesta no tiene esa forma. */
export function parseAidCatalog(data: unknown, origin: string, query?: string): Product[] | null {
  if (!Array.isArray(data) || !data.length || !data.every((p) => typeof p?.id === 'string' && typeof p?.name === 'string' && Number.isInteger(p?.price))) return null;
  const products: Product[] = data.map((p) => ({
    id: p.id, name: p.name, price: p.price, currency: 'CLP', url: origin, available: null,
    ...(typeof p.description === 'string' && { description: p.description }),
  }));
  // La ruta del contrato no trae búsqueda, así que se filtra aquí.
  const words = fold(query ?? '').split(/\s+/).filter(Boolean);
  const matches = products.filter((p) => words.every((w) => fold(`${p.name} ${p.description ?? ''}`).includes(w)));
  // shortcut: si nada calza se devuelve el catálogo entero, que en la tienda demo es chico; con catálogos grandes hay que buscar en la tienda.
  return matches.length ? matches : products;
}

/** Formas de entrega de una tienda que trabaja con Aid (`GET /api/aid/delivery` del contrato), o null si la respuesta no tiene esa forma. */
export function parseDeliveryOptions(data: any): DeliveryOption[] | null {
  const options = Array.isArray(data?.options) ? data.options.slice(0, 5) : [];
  if (!options.length || !options.every((o: any) => typeof o?.id === 'string' && typeof o?.name === 'string' && Number.isInteger(o?.price) && o.price >= 0)) return null;
  // Lo que escribe la tienda llega al modelo: se recorta (H16).
  return options.map((o: any) => ({ id: o.id.slice(0, 40), name: o.name.slice(0, 60), price: o.price, detail: typeof o.detail === 'string' ? o.detail.slice(0, 200) : '' }));
}

async function readPlatform(platform: Platform, origin: string, query: string | undefined, deadline: AbortSignal): Promise<Product[]> {
  const q = encodeURIComponent(query ?? '');
  if (platform === 'vtex') return parseVtex(await getJson(`${origin}/api/catalog_system/pub/products/search?${query ? `ft=${q}&` : ''}_from=0&_to=${LIMIT - 1}`, deadline));
  if (platform === 'woocommerce') return parseWoo(await getJson(`${origin}/wp-json/wc/store/v1/products?search=${q}&per_page=${LIMIT}`, deadline));
  if (!query) return parseShopifyProducts(await getJson(`${origin}/products.json?limit=${LIMIT}`, deadline), origin);
  return parseShopifySuggest(await getJson(`${origin}/search/suggest.json?q=${q}&resources[type]=product&resources[limit]=${LIMIT}`, deadline), origin);
}

/** URL de búsqueda que la tienda declara para Google (SearchAction de schema.org), con la búsqueda ya puesta. */
export function searchUrlFromJsonLd(blocks: string[], query: string): string | null {
  for (const block of blocks) {
    let data: any;
    try { data = JSON.parse(block); } catch { continue; }
    const nodes = [data].flat().flatMap((n: any) => [n, ...[n?.['@graph'] ?? []].flat()]);
    for (const node of nodes) {
      const target = [node?.potentialAction].flat().find((a: any) => a?.['@type'] === 'SearchAction')?.target;
      const template: unknown = typeof target === 'string' ? target : target?.urlTemplate;
      // El nombre del hueco cambia según la tienda ({search_term_string}, {q}...).
      if (typeof template === 'string' && /\{[^}]+\}/.test(template)) return template.replace(/\{[^}]+\}/, encodeURIComponent(query));
    }
  }
  return null;
}

// Buscadores visibles típicos: los de tipo search, los que se llaman q, s o Ntt, o los que dicen "busca".
const SEARCH_BOX = 'input[type="search"], input[name="q"], input[name="s"], input[name="Ntt"], input[name*="search" i], input[placeholder*="busca" i], input[aria-label*="busca" i]';

/** Reglas de robots.txt según RFC 9309: un 4xx es "sin reglas"; un 5xx o no poder leerlo es "todo prohibido". */
export async function fetchRobots(robotsUrl: string, deadline?: AbortSignal): Promise<ReturnType<typeof robotsParser>> {
  try {
    const res = await get(robotsUrl, deadline);
    if (res.status >= 500) return robotsParser(robotsUrl, 'User-agent: *\nDisallow: /');
    return robotsParser(robotsUrl, res.ok ? await readText(res) : '');
  } catch {
    return robotsParser(robotsUrl, 'User-agent: *\nDisallow: /');
  }
}

const tooSlow = () => new Error(`La tienda tardó más de ${BROWSE_DEADLINE_MS / 1000} s en responder.`);

async function readWithBrowser(url: string, query: string | undefined, deadline: AbortSignal): Promise<BrowseResult> {
  if (deadline.aborted) throw tooSlow();
  // Se revisa y se suma sin await de por medio, para que dos llamadas no pasen a la vez el mismo cupo.
  if (openBrowsers >= MAX_BROWSERS) throw new Error('Estoy leyendo otras tiendas con el navegador. Intenta de nuevo en unos segundos.');
  openBrowsers++;
  try {
    return await readWithBrowserSlot(url, query, deadline);
  } finally {
    openBrowsers--;
  }
}

async function readWithBrowserSlot(url: string, query: string | undefined, deadline: AbortSignal): Promise<BrowseResult> {
  const robots = new Map<string, ReturnType<typeof fetchRobots>>();
  const allowed = async (target: string) => {
    const robotsUrl = new URL('/robots.txt', target).href;
    if (!robots.has(robotsUrl)) robots.set(robotsUrl, fetchRobots(robotsUrl, deadline));
    return (await robots.get(robotsUrl))!.isAllowed(target, USER_AGENT) !== false;
  };
  const robotsError = (target: string) => new Error(`El robots.txt de ${new URL(target).host} no deja que AidBot lea esta página.`);

  // Una revisión de DNS por host, no una por cada imagen o script de la página.
  const publicHosts = new Map<string, Promise<boolean>>();
  const isPublic = (target: string) => {
    const httpUrl = target.replace(/^ws(s?):/, 'http$1:');
    const { protocol, host } = new URL(httpUrl);
    const key = `${protocol}//${host}`;
    if (!publicHosts.has(key)) publicHosts.set(key, assertPublicUrl(httpUrl).then(() => true, () => false));
    return publicHosts.get(key)!;
  };

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  // Al cumplirse el plazo (o si el cliente se va) se cierra el navegador, y lo que estaba esperando falla al tiro.
  const stop = () => { browser.close().catch(() => {}); };
  deadline.addEventListener('abort', stop, { once: true });
  try {
    if (deadline.aborted) throw tooSlow();
    // Sin service workers: sus pedidos no pasan por route y podrían llegar a la red interna.
    const context = await browser.newContext({ userAgent: USER_AGENT, serviceWorkers: 'block' });
    const page = await context.newPage();
    let blockedByRobots: string | null = null;
    // Lo que pida la página (scripts, llamadas a APIs) pasa por la revisión de direcciones internas,
    // y cada página que se abre (también la de resultados de búsqueda) por el robots.txt.
    // shortcut: route no ve los saltos de redirección: una imagen que redirige a una IP interna se pide igual (sin que leamos la respuesta). Para cerrarlo, pasar Chromium por un proxy que revise cada salto.
    await page.route('**/*', async (route) => {
      const req = route.request();
      if (!(await isPublic(req.url()))) return route.abort();
      if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !(await allowed(req.url()))) {
        blockedByRobots = req.url();
        return route.abort();
      }
      return route.continue();
    });
    // Los WebSocket no pasan por route.
    await page.routeWebSocket(/.*/, async (ws) => {
      if (await isPublic(ws.url())) ws.connectToServer();
      else await ws.close();
    });
    const open = async (target: string) => {
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch((err) => {
        throw blockedByRobots ? robotsError(blockedByRobots) : err;
      });
      // Las páginas armadas con JavaScript cargan el catálogo después; si nunca se calma la red, seguimos igual.
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    };
    const jsonLd = () => page.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => e.textContent ?? ''));

    await open(url);
    if (query) {
      const searchUrl = searchUrlFromJsonLd(await jsonLd(), query);
      if (searchUrl) {
        await open(searchUrl);
      } else {
        // shortcut: solo encuentra buscadores ya visibles; si hay que tocar un ícono para que aparezca, se queda en la portada.
        const box = page.locator(SEARCH_BOX).filter({ visible: true }).first();
        if (await box.count()) {
          const before = page.url();
          await box.fill(query, { timeout: ACTION_TIMEOUT_MS });
          await box.press('Enter', { timeout: ACTION_TIMEOUT_MS });
          await page.waitForURL((u) => u.href !== before, { timeout: 8000 }).catch(() => {});
          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        }
      }
      // Las tiendas que arman los resultados sin cambiar de página no pasan por route: se revisa dónde quedó.
      if (blockedByRobots || !(await allowed(page.url()))) throw robotsError(blockedByRobots ?? page.url());
    }
    // La página principal pudo terminar en otra dirección después de redirigir: se revisa dónde quedó.
    await assertPublicUrl(page.url());

    const products = productsFromJsonLd(await jsonLd(), page.url()).slice(0, LIMIT);
    if (products.length) return { source: 'browser', products };
    // El menú y el pie de página se comen el límite de texto; si la página marca su contenido principal, se usa ese.
    const main = page.locator('main').first();
    const text = (await main.count()) ? await main.innerText({ timeout: ACTION_TIMEOUT_MS }) : await page.innerText('body', { timeout: ACTION_TIMEOUT_MS });
    return { source: 'browser', products: [], page_text: text.slice(0, PAGE_TEXT_LIMIT) };
  } catch (err) {
    throw deadline.aborted ? tooSlow() : err;
  } finally {
    deadline.removeEventListener('abort', stop);
    await browser.close();
  }
}

/** `signal` es el del cliente MCP: si se va, se corta todo. Además hay un plazo único para toda la llamada. */
export async function browseStore(storeUrl: string, query?: string, signal?: AbortSignal): Promise<BrowseResult> {
  const deadline = AbortSignal.any([AbortSignal.timeout(BROWSE_DEADLINE_MS), ...(signal ? [signal] : [])]);
  await assertPublicUrl(storeUrl);
  const { origin } = new URL(storeUrl);
  const home = await get(storeUrl, deadline).catch(() => null);
  // Si la portada corta a medio leer (lenta o muy pesada) se sigue igual, solo con los headers.
  const platform = home?.ok ? detectPlatform(home.headers, await readText(home).catch(() => '')) : null;
  if (platform) {
    try {
      return { source: platform, products: (await readPlatform(platform, origin, query, deadline)).slice(0, LIMIT) };
    } catch { /* lector bloqueado o cambió el formato: se intenta con el navegador */ }
  }
  // Tienda que trabaja con Aid: publica su catálogo, con el id que pide pay_at_store, en la ruta del contrato.
  // shortcut: lee `/api/products` del contrato; cuando el SDK publique /.well-known/agent-actions.json (kb/ideas/modelo-de-grant.md), descubrirlo desde ahí.
  const aidCatalog = await getJson(`${origin}/api/products`, deadline).then((d) => parseAidCatalog(d, origin, query), () => null);
  if (aidCatalog) {
    // Sin formas de entrega se puede ver el catálogo igual: el agente le pregunta a la persona sin precios de envío.
    const delivery = await getJson(`${origin}/api/aid/delivery`, deadline).then(parseDeliveryOptions, () => null);
    return { source: 'aid', products: aidCatalog.slice(0, LIMIT), ...(delivery && { delivery_options: delivery }) };
  }
  return readWithBrowser(storeUrl, query, deadline);
}
