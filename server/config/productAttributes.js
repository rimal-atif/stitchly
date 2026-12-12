/*
 * Optional product attributes (Phase A): occasion, season and style tags.
 * The values line up with the AI Outfit Stylist's choices (config/stylist.js), so a product tagged
 * "Party" / "Eastern" matches a shopper who picks Party / Eastern exactly.
 */
import { OCCASIONS, STYLES } from './stylist.js';

// "Other" is a shopper choice ("something else"), not something a product is made for
export const PRODUCT_OCCASIONS = OCCASIONS.filter((o) => o !== 'Other');
export const PRODUCT_SEASONS = ['Summer', 'Winter', 'Monsoon', 'Spring/Autumn', 'All Season'];
export const PRODUCT_STYLES = [...STYLES];

// Which product seasons suit the shopper's weather choice in the Stylist
export const SEASONS_FOR_WEATHER = {
  Hot: ['Summer', 'All Season'],
  Cold: ['Winter', 'All Season'],
  Rainy: ['Monsoon', 'Summer', 'All Season'],
  Moderate: ['Spring/Autumn', 'All Season'],
};

export const PRODUCT_ATTRIBUTE_OPTIONS = {
  occasions: PRODUCT_OCCASIONS,
  seasons: PRODUCT_SEASONS,
  styles: PRODUCT_STYLES,
};
