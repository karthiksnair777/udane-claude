/* Real photos of common goods, from Wikimedia Commons. Each was looked at by a person before it was listed.
   id in catalogue.js | file name on Commons. Items left out had no free photo that suits them, so the shop picks one or takes its own. */
import CATALOGUE from './catalogue.js';
const FILES = Object.fromEntries(`
matta-loose|Kerala matta rice.jpg
jaya-loose|Riso parboiled.jpg
raw-rice|Raw White Rice.jpg
ponni|A closeup of white Ponni Rice.JPG
biriyani-rice|Basmati Rice India, raw.jpg
sugar|A Bowl of Sugar 2.jpg
jaggery|(1) Jaggery Gud Punjab India.jpg
salt|Seasalt.jpg
atta1|Wheat-flour.jpg
maida|All-Purpose Flour (4107895947).jpg
rava|Sa semolina far.jpg
puttupodi|Rice flour 2.jpg
appampodi|Rice flour 2.jpg
aval|Poha.jpg
toor|Dhor dal.jpg
moong|Sa green gram.jpg
chana|Black chickpeas in Village Market.jpg
urad|Peeled urad beans.jpg
vanpayar|Patterned cowpea (20240529).jpg
greenpeas|Dried Green Peas.jpg
coconut-oil|Coconut oil bottle in the background of dried coconuts from Kaleeswari Farm.jpg
coconut-oil-half|Coconut oil bottle in the background of dried coconuts from Kaleeswari Farm.jpg
sunflower|Sunflower oil.jpg
palm-oil|Cooking oil.jpg
chilli|Byadgi chili powder.jpg
kashmiri|Kashmiri Red Chilli.JPG
coriander|Coriander Powder.jpg
turmeric|Turmeric Powder on a Spoon - Black Background.jpg
garam|Garam Masala 1.jpg
sambar|Sambar powder.jpg
pepper|Black Peppercorns.jpg
mustard|Black mustard seeds.jpg
fenugreek|Fenugreek seed.JPG
cumin|Dried cumin seeds.jpg
tamarind|Tamarind pulp.jpg
kudampuli|Sun Dried and Smoked Gambooge Close Up.jpg
papad|Pappadam eaten in Kerala.jpg
pickle|Mango pickle 05.jpg
onion|India - Koyambedu Market - Onions 08 (3987045248).jpg
small-onion|Shallot (Sambar Onion) (2).JPG
potato|Kabale Irish Potato Market in Western Uganda 05.jpg
tomato|Tomatoes at a market in Maracaibo.jpg
garlic|Bulbs of Garlic Displayed For Sale At A Local Market.jpg
ginger|Ginger rhizomes.jpg
greenchilli|Green Chillies of Salem Tamil Nadu.jpg
carrot|Carrots at a market in Maracaibo.jpg
tapioca|Cassava tubers.jpg
banana-nendran|A bunch of Plantain.jpg
banana-small|Cavendish banana from Maracaibo.jpg
coconut|Coconuts, Shaheed Island, Andamans.jpg
egg|White chicken eggs.jpg
milk|Glass of Milk (33657535532).jpg
curd|Curd India.jpg
bread|White bread.jpg
rusk|Zwieback-1.jpg
tea|Ceylon tea Leafs.JPG
tea100|Ceylon tea Leafs.JPG
coffee|Café molido.jpg
biscuit|Biscuits on a plate, Goa India.JPG
chips|Banana chips 04.jpg
mixture|Bombaymix.jpg
noodles|Mama instant noodle block.jpg
semiya|Seviya Kheer Vermicelli Pudding Indian Sweets.jpg
water|Plastic water bottle with water filled in it.jpg
bathsoap|Soap in blue dish.JPG
washpowder|Blue particles in Washing Powder.jpg
toothpaste|舒客 Shuke cherry blossom enzyme toothpaste in a tube.jpg
toothbrush|Toothbrush x3 20050716 002.jpg
matchbox|Box of matches, German, 1940s.JPG
candle|White candle (transparent).png
agarbatti|Incense sticks in bangalore.jpg
mosquito|Katorisenkou1.jpg
pads|A Sanitary Towel on White Background.jpg
battery|IKEA LADDA rechargeable AA-batteries.jpg
pen|Ballpoint Pen.jpg
notebook|School exercise book 20180225.jpg`.trim().split('\n').map(l => l.split('|')));
/* "Salt 1 kg", "salt" and "Salt, loose" are the same goods. "Tata salt" is not: a brand needs its own packet photo. */
const base = s => String(s || '').toLowerCase().replace(/\d+(\.\d+)?\s*(kgs?|gms?|grams?|g|ml|ltrs?|litres?|liters?|l|pcs?)(?![a-z])/g, ' ').replace(/\b(loose|packets?|pkt|small|big|piece)\b(?! (onion|banana|ulli))/g, ' ').replace(/[\d,.()\-/]+/g, ' ').replace(/\s+/g, ' ').trim();
const MORE = { battery: 'battery', batteries: 'battery', eggs: 'egg', rice: 'ponni', 'white rice': 'ponni', 'red rice': 'matta-loose', 'kerala rice': 'matta-loose', 'basmati rice': 'biriyani-rice', dal: 'toor', 'cooking oil': 'sunflower', onions: 'onion', potatoes: 'potato', tomatoes: 'tomato', chilli: 'greenchilli', banana: 'banana-small', soap: 'bathsoap', biscuits: 'biscuit', pens: 'pen', book: 'notebook', 'note book': 'notebook', 'match box': 'matchbox', candles: 'candle', 'tea powder': 'tea', coffee: 'coffee', 'mosquito coil': 'mosquito', 'sanitary pad': 'pads', 'sanitary pads': 'pads', pappadam: 'papad', poha: 'aval', sooji: 'rava', cassava: 'tapioca', 'black pepper': 'pepper' };
const KNOWN = new Map(); for (const c of CATALOGUE) if (FILES[c.id]) for (const k of [base(c.name), base(c.ml)]) if (k && !KNOWN.has(k)) KNOWN.set(k, FILES[c.id]); for (const [k, v] of Object.entries(MORE)) if (!KNOWN.has(k)) KNOWN.set(k, FILES[v]);
export const knownPhoto = (name, ml) => KNOWN.get(base(name)) || (/[a-z]/i.test(name) ? '' : KNOWN.get(base(ml))) || '';
export const searchWords = base;
