/*
 * AI Boutique Assistant + AI product descriptions — limits, settings and the shopping vocabulary used to
 * turn a customer's question into MongoDB filters. The Gemini key and model are shared with the AI Stylist
 * (GEMINI_API_KEY / STYLIST_MODEL, read only in services/stylistAI.js).
 */

const int = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const CHAT_LIMITS = {
  message: 500, // characters in one question
  historyTurns: 10, // earlier messages sent back by the browser for context
  historyText: 1200, // characters per earlier message
  shownIds: 8, // product ids from one earlier answer
};

export const MAX_MATCHES = 10; // exact matches given to the AI
export const MAX_ALTERNATIVES = 6; // closest options when nothing matches exactly
export const MAX_CARDS = 6; // product cards in one answer

export const DESCRIPTION_LIMITS = {
  name: 120,
  category: 80,
  productType: 40,
  fabric: 80,
  colors: 12, // entries
  color: 40,
  sizes: 20, // entries
  size: 20,
  designDetails: 600,
  extraDetails: 600,
  minLength: 120, // characters a usable description must have after unsupported claims are removed
};

// Read when needed, so tests and a restarted server always see the current .env
export const assistantSettings = () => ({
  chatRateLimit: int(process.env.ASSISTANT_RATE_LIMIT, 30), // questions per visitor (IP) per window
  chatRateWindowMs: int(process.env.ASSISTANT_RATE_WINDOW_MINUTES, 10) * 60 * 1000,
  descriptionRateLimit: int(process.env.DESCRIPTION_RATE_LIMIT, 20), // generations per admin per window
  descriptionRateWindowMs: int(process.env.DESCRIPTION_RATE_WINDOW_MINUTES, 10) * 60 * 1000,
});

// ---------- vocabulary for reading a question ----------

// Size words -> the size labels used in the catalogue (matched case-insensitively)
export const SIZE_WORDS = [
  { re: /\b(extra[\s-]?small|xs)\b/, sizes: ['XS'], label: 'XS' },
  { re: /\b(extra[\s-]?large|x[\s-]?large|xl)\b/, sizes: ['XL'], label: 'XL' },
  { re: /\b(xxl|2xl|double[\s-]?xl)\b/, sizes: ['XXL'], label: 'XXL' },
  { re: /\bsmall\b|\bsize\s+s\b|\bin\s+s\b|\(s\)/, sizes: ['S'], label: 'S (small)' },
  { re: /\bmedium\b|\bsize\s+m\b|\bin\s+m\b|\(m\)/, sizes: ['M'], label: 'M (medium)' },
  { re: /\blarge\b|\bsize\s+l\b|\bin\s+l\b|\(l\)/, sizes: ['L'], label: 'L (large)' },
  { re: /\b(free[\s-]?size|one[\s-]?size)\b/, sizes: ['Free Size', 'One Size'], label: 'free size' },
];

// Colour words -> the colours they cover in the catalogue
export const COLOUR_WORDS = {
  beige: ['beige', 'cream', 'off white', 'ivory', 'champagne', 'nude', 'camel'],
  cream: ['cream', 'off white', 'ivory', 'beige'],
  ivory: ['ivory', 'off white', 'cream'],
  white: ['white', 'off white', 'ivory'],
  black: ['black'],
  grey: ['grey', 'gray', 'charcoal'],
  gray: ['grey', 'gray', 'charcoal'],
  brown: ['brown', 'rust', 'camel', 'chocolate', 'coffee', 'mocha', 'terracotta'],
  red: ['red', 'ruby', 'maroon', 'burgundy', 'crimson', 'scarlet'],
  maroon: ['maroon', 'burgundy', 'wine'],
  pink: ['pink', 'rose', 'blush', 'magenta', 'fuchsia', 'peach', 'coral'],
  purple: ['purple', 'plum', 'lilac', 'lavender', 'mauve', 'violet'],
  blue: ['blue', 'navy', 'sky', 'royal', 'indigo', 'teal', 'turquoise', 'aqua'],
  navy: ['navy', 'indigo'],
  green: ['green', 'mint', 'olive', 'sage', 'emerald', 'teal', 'bottle green'],
  yellow: ['yellow', 'mustard', 'lemon'],
  mustard: ['mustard'],
  orange: ['orange', 'rust', 'coral', 'peach', 'terracotta'],
  gold: ['gold', 'golden', 'champagne'],
  silver: ['silver'],
  teal: ['teal', 'turquoise'],
  multi: ['multi', 'multicolour', 'multicolor'],
};

// Fabric words a customer may use (matched against the product's fabric, then its name)
export const FABRIC_WORDS = ['lawn', 'cotton', 'linen', 'chiffon', 'silk', 'raw silk', 'velvet', 'khaddar', 'karandi', 'organza', 'net',
  'jacquard', 'cambric', 'crepe', 'twill', 'slub', 'wool', 'knit', 'viscose', 'rayon', 'jersey', 'tweed', 'chambray', 'voile', 'georgette',
  'satin', 'marina', 'acrylic', 'polyester'];

// "Light" fabrics for hot weather, warm fabrics for cold weather
export const LIGHT_FABRICS = ['lawn', 'cotton', 'linen', 'chiffon', 'voile', 'cambric', 'crepe', 'viscose', 'rayon', 'chambray'];
export const WARM_FABRICS = ['khaddar', 'velvet', 'wool', 'karandi', 'tweed', 'acrylic', 'knit', 'marina', 'slub'];

// Occasion words -> the product occasion tags (config/productAttributes.js) and fallback words for untagged products
export const OCCASION_WORDS = [
  { re: /\bparty|parties\b/, tag: 'Party', words: ['party', 'formal', 'festive', 'embellished', 'luxury'] },
  { re: /\bwedding|bridal|walima|mehndi|nikah|baraat\b/, tag: 'Wedding', words: ['bridal', 'wedding', 'walima', 'mehndi', 'lehenga', 'gharara'] },
  { re: /\boffice|work\b/, tag: 'Office', words: ['office', 'pret', 'cotton', 'linen'] },
  { re: /\buniversity|college|campus|class(es)?\b/, tag: 'University', words: ['casual', 'pret', 'everyday'] },
  { re: /\bcasual|everyday|daily\b/, tag: 'Casual', words: ['casual', 'everyday', 'pret'] },
  { re: /\bformal (event|dinner)|dinner\b/, tag: 'Formal Event', words: ['formal', 'luxury'] },
  { re: /\beid|festive|festival\b/, tag: 'Festive Occasion', words: ['festive', 'eid', 'jacquard'] },
];

// Product type words -> category names (matched against visible categories) and words in product names
export const TYPE_WORDS = [
  { re: /\bdress(es)?|maxi(s)?|frock\b/, label: 'dresses', categories: ['Dresses & Maxis'], name: ['dress', 'maxi', 'frock'] },
  { re: /\bco[\s-]?ord(s| sets?)?\b/, label: 'co-ord sets', categories: ['Co-ord Sets', 'Western Co-ord Sets'], name: ['co-ord', 'coord'] },
  { re: /\bunstitched\b/, label: 'unstitched suits', categories: ['Unstitched Suits'], name: ['unstitched'] },
  { re: /\bsuits?\b|\b[23][\s-]?piece\b|\b[23]pc\b/, label: 'suits', categories: ['Unstitched Suits', 'Ready to Wear', 'Formal & Festive Wear', 'Co-ord Sets', 'Western Co-ord Sets', 'Casual Wear'], name: ['suit', 'piece'] },
  { re: /\bkurta(s)?|kurti(s)?\b/, label: 'kurtas', categories: ['Kurtas & Shirts'], name: ['kurta', 'kurti'] },
  { re: /\bshirts?|tops?|tunics?|blouses?\b/, label: 'tops & shirts', categories: ['Tops & Shirts', 'Kurtas & Shirts'], name: ['shirt', 'top', 'tunic'] },
  { re: /\btrousers?|pants|palazzo|bottoms?\b/, label: 'trousers', categories: ['Trousers & Pants'], name: ['trouser', 'pants', 'palazzo'] },
  { re: /\bskirts?\b/, label: 'skirts', categories: ['Skirts'], name: ['skirt'] },
  { re: /\bjackets?|sweaters?|sweatshirts?|hoodies?|coats?|cardigans?|pullovers?|outerwear|knitwear|jumpers?\b/, label: 'outerwear', categories: ['Jackets & Outerwear'], name: ['jacket', 'sweater', 'sweatshirt', 'hoodie', 'coat', 'cardigan', 'pullover'] },
  { re: /\blehenga(s)?|gharara(s)?|bridal\b/, label: 'bridal wear', categories: ['Bridal Wear'], name: ['lehenga', 'gharara', 'bridal'] },
  { re: /\bscarf|scarves|stole(s)?\b/, label: 'scarves', categories: ['Scarves'], name: ['scarf'] },
  { re: /\bdupatta(s)?|shawl(s)?\b/, label: 'dupattas & shawls', categories: ['Dupattas & Shawls'], name: ['dupatta', 'shawl'] },
  { re: /\bbags?|handbags?|clutch(es)?|purses?\b/, label: 'bags', categories: ['Handbags & Clutches'], name: ['bag', 'clutch'] },
  { re: /\bshoes?|khussa(s)?|footwear|sandals?|heels\b/, label: 'footwear', categories: ['Footwear & Khussa'], name: ['khussa', 'shoe'] },
  { re: /\bjewel(le)?ry|earrings?|necklaces?|bangles?|jhumka(s)?\b/, label: 'jewellery', categories: ['Jewellery'], name: ['earring', 'necklace', 'bangle', 'jhumka'] },
  { re: /\baccessor(y|ies)\b/, label: 'accessories', categories: ['Accessories'], name: [] },
  { re: /\beastern|desi|traditional|shalwar|kameez\b/, label: 'eastern wear', categories: ['Eastern Wear'], name: [] },
  { re: /\bwestern\b/, label: 'western wear', categories: ['Western Wear'], name: [] },
];

// Categories that hold complete outfits ("winter dresses" in everyday Pakistani English)
export const ANY_OUTFIT = ['Dresses & Maxis', 'Unstitched Suits', 'Ready to Wear', 'Formal & Festive Wear', 'Co-ord Sets', 'Western Co-ord Sets', 'Casual Wear', 'Kurtas & Shirts'];

// Design words that narrow the search (matched in the product name or description)
export const DESIGN_WORDS = ['embroidered', 'printed', 'solid', 'embellished', 'sequin', 'zari', 'gota', 'chikankari', 'pleated', 'floral',
  'knitted', 'quilted', 'digital print', 'self jacquard', 'two tone', 'striped', 'stripe'];
