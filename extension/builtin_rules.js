// Built-in cosmetic selectors for hosts where the published lists lag behind
// the site's markup. Keep entries minimal, semantic (data-* hooks), and add a
// unit test for every host (test/builtin_rules.test.mjs).
//
// market.yandex.ru: Yandex Market's monetization widgets. The lists already
// hide @monetize/MainShowcase, @monetize/HeroContentCarousel,
// @monetize/HeroSlideshow, @monetize/HeroBannerCarousel*, @marketfront/RecomAdv
// and @monetize/AdvStreamer, but the 2026-12 markup uses new names:
//   - @monetize/HeroShowcase (div[data-zone-name="heroSlideshow"] inside):
//     the ad banner carousel — top hero on the main page (720x300 slides from
//     avatars.mds.yandex.net/get-market-adv/...) and the right-column promo
//     banner on product cards ("А также смотрят" block, slides carry
//     data-zone-name="linkSnippet" and the class urbanads-dark)
//   - data-zone-name="headerPromoStreamer" / data-banner-manager-id
//     "madvHeaderPromo-…": the header billboard promo strip
const BUILTIN_COSMETIC = {
  'market.yandex.ru': [
    'div[data-apiary-widget-name="@monetize/HeroShowcase"]',
    'div[data-zone-name="heroSlideshow"]',
    'div[data-zone-name="headerPromoStreamer"]',
    'div[data-banner-manager-id^="madvHeaderPromo"]',
  ],
};

export function builtinSelectorsFor(host) {
  if (!host) return [];
  const h = String(host).toLowerCase();
  for (const k of Object.keys(BUILTIN_COSMETIC)) {
    if (h === k || h.endsWith('.' + k)) return BUILTIN_COSMETIC[k].slice();
  }
  return [];
}

export function builtinHosts() {
  return Object.keys(BUILTIN_COSMETIC);
}
