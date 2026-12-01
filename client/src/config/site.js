// Stitchly brand settings — change the name, tagline or imagery here and it updates everywhere.
export const SITE = {
  name: 'Stitchly',
  tagline: 'Pakistani fashion, thoughtfully stitched',
  description:
    'An online boutique for Pakistani clothing and accessories — from everyday lawn to festive formals.',
  country: 'Pakistan',
  currency: 'PKR',
};

// Hero photographs (Unsplash License — free to use; credit kept for courtesy).
// Images are loaded from images.unsplash.com; the layout still looks fine if they cannot load.
const unsplash = (id, w) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=75`;

export const HERO_IMAGES = {
  main: {
    src: unsplash('photo-1733470324488-d0e10d014d80', 900),
    alt: 'Model wearing a cream embroidered Pakistani outfit in front of a floral arch',
  },
  secondary: [
    {
      src: unsplash('photo-1733470381571-c3d082e68457', 500),
      alt: 'Model in a red embroidered shalwar kameez with dupatta',
    },
    {
      src: unsplash('photo-1705920824583-0e783235394d', 500),
      alt: 'Model in a lilac embroidered chiffon outfit',
    },
  ],
  credits: [
    { name: 'Shireen Lakdawala', url: 'https://unsplash.com/@shireenlakdawala1' },
    { name: 'Muneeb Malhotra', url: 'https://unsplash.com/@muneebmalhotra' },
  ],
};

// Placeholder social links — replace "#" with real profile URLs when available
export const SOCIAL_LINKS = [
  { label: 'Instagram', href: '#' },
  { label: 'Facebook', href: '#' },
  { label: 'TikTok', href: '#' },
];
