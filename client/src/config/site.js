// Stitchly brand settings — change the name, tagline or imagery here and it updates everywhere.
export const SITE = {
  name: 'Stitchly',
  tagline: 'Pakistani fashion, thoughtfully stitched',
  description:
    'An online boutique for Pakistani clothing and accessories — from everyday lawn to festive formals.',
  country: 'Pakistan',
  currency: 'PKR',
};

// Hero photography: real products from the Stitchly catalogue (their own authorised Sapphire / Beechtree photos,
// loaded from the store API — no stock or external images). Each slot lists product ids in order of preference;
// the first one that is still active in the store is shown, and each photo links to that product's page.
export const HERO_PRODUCTS = [
  // Large photograph — festive (Sapphire 2 Piece - Embroidered Raw Silk Suit)
  { label: 'Festive edit', ids: ['6b15464ca8ba2228d9eb5075', '6b15464ca8ba2228d9eb5049', '6b145e2537c697fccbb1069d'] },
  // Eastern — Beechtree 2 Piece Embroidered Paper Cotton Suit (Luxury Pret)
  { label: 'Eastern', ids: ['6b145e2537c697fccbb106a0', '6b145e2537c697fccbb106a1', '6b15464fa8ba2228d9eb539a'] },
  // Western — Sapphire Linen Blend Dress With Crochet Belt
  { label: 'Western', ids: ['6b154652a8ba2228d9eb564f', '6b154652a8ba2228d9eb5638', '6b154652a8ba2228d9eb5676'] },
];

// "About Stitchly" band on the homepage: one round photograph of a real product (first active id wins)
export const BRAND_BAND_PRODUCTS = [
  // Sapphire Embroidered Bedford Shirt (olive)
  { label: 'Eastern', ids: ['6b15464ca8ba2228d9eb506d', '6b154650a8ba2228d9eb543e', '6b145e2537c697fccbb1069f'] },
];

// Contact details and social links shown in the footer.
// DEMO VALUES — clearly fake placeholders for the university demo. Replace them with the boutique's real
// WhatsApp number, email and social profile URLs before going live (the footer reads everything from here).
export const CONTACT = {
  whatsapp: { display: '+92 300 0000000', number: '923000000000' }, // number: digits only, country code first
  email: 'hello@stitchly.example',
  phone: { display: '+92 42 0000 0000', href: 'tel:+924200000000' },
  hours: 'Mon – Sat, 11am – 8pm',
  location: 'Online boutique · Delivering across Pakistan',
};

export const SOCIAL_LINKS = [
  { label: 'Instagram', icon: 'instagram', href: 'https://www.instagram.com/' },
  { label: 'Facebook', icon: 'facebook', href: 'https://www.facebook.com/' },
  { label: 'TikTok', icon: 'tiktok', href: 'https://www.tiktok.com/' },
  { label: 'WhatsApp', icon: 'whatsapp', href: `https://wa.me/${CONTACT.whatsapp.number}` },
  { label: 'Email', icon: 'mail', href: `mailto:${CONTACT.email}` },
];
