// Katalog testowy (lorem ipsum) dla dostawcy mock — deterministyczny, 60 utworów.
const TITLES = [
  'Lorem Ipsum Dolor', 'Consectetur Adipiscing', 'Sed Do Eiusmod', 'Tempor Incididunt', 'Ut Labore Et Dolore',
  'Magna Aliqua', 'Ut Enim Ad Minim', 'Veniam Quis Nostrud', 'Exercitation Ullamco', 'Laboris Nisi',
  'Aliquip Ex Ea', 'Commodo Consequat', 'Duis Aute Irure', 'Reprehenderit In Voluptate', 'Velit Esse Cillum',
  'Lorem Pariatur', 'Excepteur Sint', 'Occaecat Cupidatat', 'Non Proident', 'Sunt In Culpa',
  'Qui Officia Deserunt', 'Mollit Anim', 'Id Est Laborum', 'Lorem Ipsum Żółw', 'Zażółć Gęślą Jaźń',
  'Łódź Nocą', 'Sąsiad Lorem', 'Pellentesque Habitant', 'Morbi Tristique', 'Senectus Et Netus',
  'Malesuada Fames', 'Ac Turpis Egestas', 'Vestibulum Ante', 'Primis In Faucibus', 'Orci Luctus',
  'Ultrices Posuere', 'Cubilia Curae', 'Lorem Donec Vitae', 'Nulla Facilisi', 'Cras Ornare',
  'Tristique Elit', 'Praesent Dapibus', 'Neque Id Cursus', 'Faucibus Tortor', 'Lorem Neque Sodales',
  'Ut Etiam Sit', 'Amet Nisl Purus', 'In Mollis Nunc', 'Sed Id Semper', 'Risus In Hendrerit',
  'Gravida Rutrum', 'Quisque Non Tellus', 'Orci Ac Auctor', 'Augue Mauris', 'Augue Neque Gravida',
  'Lorem Elementum Nibh', 'Tellus In Metus', 'Vulputate Eu Scelerisque', 'Felis Imperdiet', 'Proin Fermentum',
];
const ARTISTS = [
  'Sit Amet & Co.', 'Dolor Sit', 'Adipiscing Elit', 'Eiusmod Tempor', 'Magna Aliqua Band',
  'Zespół Łączność', 'Ąćęłń Quartet', 'Veniam Quis', 'Nostrud Trio', 'Ullamco Laboris',
];
const ALBUMS = [
  'Lorem Ipsum', 'Dolor Sit Amet', 'Consectetur', 'Adipiscing Elit', 'Sed Do', 'Eiusmod', 'Tempor Incididunt', 'Żółta Płyta',
];

export const MOCK_TRACKS = TITLES.map((title, i) => ({
  spotifyId: `mock-${String(i + 1).padStart(3, '0')}`,
  title,
  artists: i % 7 === 3 ? `${ARTISTS[i % ARTISTS.length]}, ${ARTISTS[(i + 4) % ARTISTS.length]}` : ARTISTS[i % ARTISTS.length],
  album: ALBUMS[i % ALBUMS.length],
  year: 1965 + Math.round((i * 60) / (TITLES.length - 1)),
  coverUrl: null,
}));
