import {
  computeDiscountPct,
  computeUnitPrice,
  getProviderCategories,
  INSTAMART_CATEGORIES,
  InstamartCategory,
  ProductGroup,
  ProductOffer,
  PROVIDER_META,
  ProviderId,
  ZEPTO_CATEGORIES,
  ZeptoCategory,
} from '@quicksync/shared';
import type { PublicPriceSnapshot } from './dbStore.js';

interface ReferenceSeed {
  sku: string;
  name: string;
  brand: string;
  category: string;
  packSize: string;
  price: number;
  mrp: number;
  imageUrl: string;
}

const CAT_IMG: Record<ZeptoCategory, string> = {
  'Fruits & Vegetables':
    'https://images.unsplash.com/photo-1546470427-e26264be0b11?auto=format&fit=crop&w=400&q=80',
  'Dairy, Bread & Eggs':
    'https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=400&q=80',
  'Atta, Rice, Oil & Dals':
    'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=400&q=80',
  'Masala & Dry Fruits':
    'https://images.unsplash.com/photo-1508061253366-f7da158b6d46?auto=format&fit=crop&w=400&q=80',
  'Breakfast & Instant Food':
    'https://images.unsplash.com/photo-1612929633738-8fe44f7ec841?auto=format&fit=crop&w=400&q=80',
  'Snacks & Munchies':
    'https://images.unsplash.com/photo-1566478989037-eec170784d0b?auto=format&fit=crop&w=400&q=80',
  'Cold Drinks & Juices':
    'https://images.unsplash.com/photo-1554866585-cd94860890b7?auto=format&fit=crop&w=400&q=80',
  'Tea, Coffee & Health':
    'https://images.unsplash.com/photo-1597318181409-cf64d0b5d8a2?auto=format&fit=crop&w=400&q=80',
  'Bakery & Sweet Tooth':
    'https://images.unsplash.com/photo-1511381939415-e44015466834?auto=format&fit=crop&w=400&q=80',
  'Sauces & Spreads':
    'https://images.unsplash.com/photo-1607532941433-304659e8198a?auto=format&fit=crop&w=400&q=80',
  'Cleaning & Household':
    'https://images.unsplash.com/photo-1583947215259-38e31be8751f?auto=format&fit=crop&w=400&q=80',
  'Personal Care & Bath':
    'https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=400&q=80',
  'Baby Care':
    'https://images.unsplash.com/photo-1515488042361-ee00e0ddd4e4?auto=format&fit=crop&w=400&q=80',
  'Frozen & Non-Veg':
    'https://images.unsplash.com/photo-1592394533824-9440e5d68530?auto=format&fit=crop&w=400&q=80',
};

type CompactSeed = [
  sku: string,
  name: string,
  brand: string,
  packSize: string,
  price: number,
  mrp: number,
  imageUrl?: string,
];

const CATEGORY_CATALOG_SEEDS: Record<ZeptoCategory, CompactSeed[]> = {
  'Fruits & Vegetables': [
    ['ref-tomato-500g', 'Fresh Hybrid Tomato', 'Farm Fresh', '500 g', 28, 35, '/images/ref-tomato-500g.jpg'],
    ['ref-onion-1kg', 'Red Onion', 'Farm Fresh', '1 kg', 44, 55, '/images/ref-onion-1kg.jpg'],
    ['ref-potato-1kg', 'Fresh Potato (Aloo)', 'Farm Fresh', '1 kg', 36, 45],
    ['ref-banana-6pcs', 'Robusta Banana', 'Farm Fresh', '6 pcs', 42, 52],
    ['ref-apple-4pcs', 'Shimla Royal Apple', 'Farm Fresh', '4 pcs', 129, 160],
    ['ref-coriander-100g', 'Fresh Coriander Leaves', 'Farm Fresh', '100 g', 15, 22, '/images/ref-coriander-100g.jpg'],
    ['ref-spinach-250g', 'Fresh Palak (Spinach)', 'Farm Fresh', '250 g', 24, 32],
    ['ref-carrot-500g', 'Ooty Red Carrot', 'Farm Fresh', '500 g', 34, 44],
    ['ref-cucumber-500g', 'Green Cucumber', 'Farm Fresh', '500 g', 26, 35],
    ['ref-capsicum-500g', 'Green Capsicum', 'Farm Fresh', '500 g', 48, 60],
    ['ref-lemon-6pcs', 'Fresh Lemon (Nimbu)', 'Farm Fresh', '6 pcs', 29, 38],
    ['ref-ginger-200g', 'Fresh Ginger (Adrak)', 'Farm Fresh', '200 g', 32, 42],
    ['ref-garlic-200g', 'Indian Garlic (Lehsun)', 'Farm Fresh', '200 g', 45, 58],
    ['ref-chilli-100g', 'Green Chilli (Hari Mirch)', 'Farm Fresh', '100 g', 18, 25],
    ['ref-bhindi-500g', 'Tender Lady Finger (Bhindi)', 'Farm Fresh', '500 g', 38, 48],
    ['ref-cauliflower-1pc', 'Fresh Cauliflower (Phool Gobhi)', 'Farm Fresh', '1 pc', 42, 55],
    ['ref-cabbage-1pc', 'Green Cabbage (Patta Gobhi)', 'Farm Fresh', '1 pc', 35, 45],
    ['ref-brinjal-500g', 'Small Purple Brinjal', 'Farm Fresh', '500 g', 34, 44],
    ['ref-pomegranate-4pcs', 'Kesar Pomegranate (Anar)', 'Farm Fresh', '4 pcs', 149, 185],
    ['ref-grapes-500g', 'Seedless Green Grapes', 'Farm Fresh', '500 g', 78, 95],
    ['ref-orange-4pcs', 'Nagpur Mandarin Orange', 'Farm Fresh', '4 pcs', 69, 88],
    ['ref-watermelon-1pc', 'Kiran Watermelon', 'Farm Fresh', '1 pc', 79, 99],
    ['ref-papaya-1pc', 'Ripe Papaya', 'Farm Fresh', '1 pc', 64, 80],
    ['ref-mushroom-200g', 'Button Mushroom Pack', 'Farm Fresh', '200 g', 54, 68],
    ['ref-sweetcorn-2pcs', 'Sweet Corn Cob', 'Farm Fresh', '2 pcs', 45, 58],
  ],
  'Dairy, Bread & Eggs': [
    ['ref-amul-taaza-1l', 'Amul Taaza Toned Milk', 'Amul', '1 L', 54, 56, '/images/ref-amul-taaza-1l.jpg'],
    ['ref-amul-gold-1l', 'Amul Gold Full Cream Milk', 'Amul', '1 L', 66, 68],
    ['ref-mother-milk-1l', 'Mother Dairy Toned Milk', 'Mother Dairy', '1 L', 54, 56],
    ['ref-amul-butter-100g', 'Amul Pasteurised Butter', 'Amul', '100 g', 58, 60, '/images/ref-amul-butter-100g.jpg'],
    ['ref-amul-butter-500g', 'Amul Salted Butter Tub', 'Amul', '500 g', 275, 285],
    ['ref-amul-paneer-200g', 'Amul Malai Fresh Paneer', 'Amul', '200 g', 92, 98],
    ['ref-id-paneer-200g', 'iD Fresh Soft Paneer', 'iD Fresh', '200 g', 99, 110],
    ['ref-amul-curd-400g', 'Amul Masti Dahi Cup', 'Amul', '400 g', 35, 38],
    ['ref-epigamia-curd-400g', 'Epigamia Greek Yogurt Natural', 'Epigamia', '400 g', 95, 110],
    ['ref-brown-eggs-6', 'Farm Fresh Brown Eggs', 'Eggoz', '6 pcs', 64, 75, '/images/ref-brown-eggs-6.jpg'],
    ['ref-white-eggs-12', 'Classic White Eggs Tray', 'Eggoz', '12 pcs', 98, 115],
    ['ref-harvest-bread-400g', 'Harvest Gold White Bread', 'Harvest Gold', '400 g', 45, 48],
    ['ref-britannia-brown-400g', 'Britannia 100% Whole Wheat Bread', 'Britannia', '400 g', 55, 60],
    ['ref-english-oven-multigrain', 'English Oven Multigrain Bread', 'English Oven', '400 g', 62, 68],
    ['ref-amul-cheese-200g', 'Amul Processed Cheese Slices', 'Amul', '200 g', 135, 145],
    ['ref-amul-mozzarella-200g', 'Amul Diced Mozzarella Cheese', 'Amul', '200 g', 124, 135],
    ['ref-amul-cream-250ml', 'Amul Fresh Cream', 'Amul', '250 ml', 68, 72],
    ['ref-amul-ghee-500ml', 'Amul Pure Cow Ghee', 'Amul', '500 ml', 325, 350],
    ['ref-cow-ghee-1l', 'Gowardhan Pure Cow Ghee', 'Gowardhan', '1 L', 649, 710],
    ['ref-yakult-5pcs', 'Yakult Probiotic Drink', 'Yakult', '5 pcs', 85, 90],
    ['ref-amul-buttermilk-1l', 'Amul Masti Spiced Buttermilk', 'Amul', '1 L', 72, 80],
    ['ref-amul-lassi-250ml', 'Amul Rose Lassi', 'Amul', '250 ml', 25, 28],
    ['ref-pav-6pcs', 'English Oven Ladi Pav', 'English Oven', '6 pcs', 38, 42],
    ['ref-burger-buns-4pcs', 'Harvest Gold Burger Buns', 'Harvest Gold', '4 pcs', 40, 45],
    ['ref-tofu-200g', 'Sofit Soya Paneer Tofu', 'Sofit', '200 g', 72, 85],
  ],
  'Atta, Rice, Oil & Dals': [
    ['ref-atta-5kg', 'Aashirvaad Shudh Chakki Atta', 'Aashirvaad', '5 kg', 245, 280, '/images/ref-atta-5kg.jpg'],
    ['ref-atta-10kg', 'Aashirvaad Whole Wheat Atta', 'Aashirvaad', '10 kg', 469, 530],
    ['ref-fortune-atta-5kg', 'Fortune Chakki Fresh Atta', 'Fortune', '5 kg', 229, 265],
    ['ref-daawat-basmati-1kg', 'Daawat Rozana Basmati Rice', 'Daawat', '1 kg', 108, 130],
    ['ref-india-gate-5kg', 'India Gate Classic Basmati Rice', 'India Gate', '5 kg', 689, 795],
    ['ref-sona-masoori-5kg', '24 Mantra Organic Sona Masoori Rice', '24 Mantra', '5 kg', 395, 450],
    ['ref-oil-1l', 'Fortune Sunlite Refined Sunflower Oil', 'Fortune', '1 L', 138, 165, '/images/ref-oil-1l.jpg'],
    ['ref-saffola-oil-1l', 'Saffola Gold Blended Oil', 'Saffola', '1 L', 169, 205],
    ['ref-mustard-oil-1l', 'Fortune Kachi Ghani Mustard Oil', 'Fortune', '1 L', 164, 195],
    ['ref-olive-oil-500ml', 'Borges Extra Virgin Olive Oil', 'Borges', '500 ml', 599, 799],
    ['ref-toor-dal-1kg', 'Tata Sampann Unpolished Toor Dal', 'Tata Sampann', '1 kg', 184, 215],
    ['ref-moong-dal-1kg', 'Tata Sampann Yellow Moong Dal', 'Tata Sampann', '1 kg', 152, 180],
    ['ref-masoor-dal-1kg', 'Tata Sampann Red Masoor Dal', 'Tata Sampann', '1 kg', 136, 160],
    ['ref-chana-dal-1kg', 'Tata Sampann Chana Dal', 'Tata Sampann', '1 kg', 112, 135],
    ['ref-urad-dal-1kg', 'Tata Sampann White Urad Dal', 'Tata Sampann', '1 kg', 168, 195],
    ['ref-rajma-1kg', 'Tata Sampann Kashmiri Rajma', 'Tata Sampann', '1 kg', 178, 210],
    ['ref-kabuli-chana-1kg', 'Fortune Kabuli Chana', 'Fortune', '1 kg', 165, 195],
    ['ref-besan-500g', 'Tata Sampann Fine Besan', 'Tata Sampann', '500 g', 68, 82],
    ['ref-suji-500g', 'Fortune Bombay Rava (Suji)', 'Fortune', '500 g', 42, 52],
    ['ref-maida-500g', 'Rajdhani Refined Maida', 'Rajdhani', '500 g', 36, 45],
    ['ref-poha-500g', 'Tata Sampann Thick Poha', 'Tata Sampann', '500 g', 54, 65],
    ['ref-sugar-1kg', 'Madhur Pure & Hygienic Sugar', 'Madhur', '1 kg', 58, 66],
    ['ref-jaggery-500g', '24 Mantra Organic Jaggery Powder', '24 Mantra', '500 g', 88, 105],
    ['ref-tata-salt-1kg', 'Tata Salt Vacuum Evaporated', 'Tata Salt', '1 kg', 27, 29, '/images/ref-tata-salt-1kg.jpg'],
    ['ref-rock-salt-1kg', 'Tata Salt Sendha Namak', 'Tata Salt', '1 kg', 98, 120],
  ],
  'Masala & Dry Fruits': [
    ['ref-almonds-200g', 'California Almonds', 'Farmley', '200 g', 215, 279, '/images/ref-almonds-200g.jpg'],
    ['ref-cashews-200g', 'Whole W320 Cashews (Kaju)', 'Farmley', '200 g', 239, 299],
    ['ref-raisins-250g', 'Seedless Green Raisins (Kishmish)', 'Happilo', '250 g', 119, 155],
    ['ref-walnuts-200g', 'Kashmiri Walnut Kernels', 'Happilo', '200 g', 289, 360],
    ['ref-pistachios-200g', 'Roasted & Salted Pistachios', 'Happilo', '200 g', 279, 349],
    ['ref-dates-400g', 'Lion Arabian Seedless Dates', 'Lion', '400 g', 149, 185],
    ['ref-makhana-100g', 'Farmley Phool Makhana', 'Farmley', '100 g', 129, 160],
    ['ref-turmeric-200g', 'Everest Haldi (Turmeric) Powder', 'Everest', '200 g', 68, 78],
    ['ref-chilli-pwd-200g', 'Everest Tikhalal Chilli Powder', 'Everest', '200 g', 92, 108],
    ['ref-coriander-pwd-200g', 'Everest Dhaniya Powder', 'Everest', '200 g', 64, 75],
    ['ref-garam-masala-100g', 'MDH Garam Masala', 'MDH', '100 g', 86, 98],
    ['ref-kitchen-king-100g', 'Everest Kitchen King Masala', 'Everest', '100 g', 84, 95],
    ['ref-pav-bhaji-100g', 'Everest Pav Bhaji Masala', 'Everest', '100 g', 82, 92],
    ['ref-chana-masala-100g', 'MDH Chana Masala', 'MDH', '100 g', 79, 90],
    ['ref-sambhar-masala-100g', 'MTR Sambar Powder', 'MTR', '100 g', 74, 85],
    ['ref-jeera-200g', 'Catch Whole Cumin Seeds (Jeera)', 'Catch', '200 g', 128, 155],
    ['ref-mustard-seeds-200g', 'Tata Sampann Black Mustard Seeds', 'Tata Sampann', '200 g', 48, 58],
    ['ref-black-pepper-100g', 'Catch Whole Black Pepper', 'Catch', '100 g', 135, 160],
    ['ref-cardamom-50g', 'Everest Green Cardamom (Elaichi)', 'Everest', '50 g', 175, 210],
    ['ref-hing-50g', 'Everest Yellow Hing Powder', 'Everest', '50 g', 96, 110],
    ['ref-kasuri-methi-50g', 'MDH Kasuri Methi', 'MDH', '50 g', 54, 64],
    ['ref-chia-seeds-200g', 'True Elements Raw Chia Seeds', 'True Elements', '200 g', 149, 199],
    ['ref-flax-seeds-200g', 'True Elements Roasted Flax Seeds', 'True Elements', '200 g', 99, 130],
    ['ref-pumpkin-seeds-200g', 'Farmley Raw Pumpkin Seeds', 'Farmley', '200 g', 159, 199],
    ['ref-oregano-40g', 'Keya Italian Oregano Seasoning', 'Keya', '40 g', 89, 105],
  ],
  'Breakfast & Instant Food': [
    ['ref-maggi-280g', 'Maggi 2-Minute Masala Noodles', 'Nestle', '280 g', 56, 60, '/images/ref-maggi-280g.jpg'],
    ['ref-maggi-pack-12', 'Maggi Masala Family Pack', 'Nestle', '840 g', 158, 175],
    ['ref-yippee-240g', 'Sunfeast YiPPee! Magic Masala', 'Sunfeast', '240 g', 52, 60],
    ['ref-top-ramen-280g', 'Nissin Top Ramen Curry Noodles', 'Nissin', '280 g', 58, 64],
    ['ref-buldak-140g', 'Samyang Buldak Hot Chicken Ramen', 'Samyang', '140 g', 129, 150],
    ['ref-quaker-oats-1kg', 'Quaker Rolled Oats', 'Quaker', '1 kg', 185, 225],
    ['ref-saffola-oats-1kg', 'Saffola Masala Oats Classic', 'Saffola', '500 g', 179, 210],
    ['ref-kelloggs-cornflakes-475g', 'Kellogg\'s Original Corn Flakes', 'Kellogg\'s', '475 g', 195, 225],
    ['ref-kelloggs-chocos-375g', 'Kellogg\'s Chocos', 'Kellogg\'s', '375 g', 199, 230],
    ['ref-bagrrys-muesli-400g', 'Bagrry\'s Crunchy Fruit & Nut Muesli', 'Bagrry\'s', '400 g', 239, 295],
    ['ref-yogabar-muesli-400g', 'Yogabar Dark Chocolate Muesli', 'Yogabar', '400 g', 249, 299],
    ['ref-id-dosa-batter-1kg', 'iD Fresh Idli & Dosa Batter', 'iD Fresh', '1 kg', 94, 105],
    ['ref-mtr-rava-idli-500g', 'MTR Rava Idli Mix', 'MTR', '500 g', 115, 130],
    ['ref-mtr-upma-500g', 'MTR Instant Upma Mix', 'MTR', '500 g', 105, 120],
    ['ref-knorr-soup-44g', 'Knorr Classic Thick Tomato Soup', 'Knorr', '53 g', 59, 65],
    ['ref-knorr-manchow-44g', 'Knorr Hot & Sour Veg Soup', 'Knorr', '44 g', 59, 65],
    ['ref-bambino-vermicelli-400g', 'Bambino Roasted Vermicelli', 'Bambino', '400 g', 54, 62],
    ['ref-disano-penne-500g', 'Disano Durum Wheat Penne Pasta', 'Disano', '500 g', 129, 175],
    ['ref-sunfeast-pasta-65g', 'Sunfeast YiPPee! Pasta Treat Cheese', 'Sunfeast', '65 g', 30, 35],
    ['ref-haldiram-pavbhaji-300g', 'Haldiram\'s Ready-to-Eat Pav Bhaji', 'Haldiram\'s', '300 g', 115, 130],
    ['ref-mtr-dal-makhani-300g', 'MTR Dal Makhani Meal Pack', 'MTR', '300 g', 119, 135],
    ['ref-chings-hakka-150g', 'Ching\'s Secret Veg Hakka Noodles', 'Ching\'s', '150 g', 35, 40],
    ['ref-pintola-pb-350g', 'Pintola All Natural Peanut Butter', 'Pintola', '350 g', 169, 199],
    ['ref-kissan-jam-500g', 'Kissan Mixed Fruit Jam', 'Kissan', '500 g', 165, 190],
    ['ref-dabur-honey-500g', 'Dabur Pure Honey', 'Dabur', '500 g', 219, 255],
  ],
  'Snacks & Munchies': [
    ['ref-lays-50g', 'Lay\'s India\'s Magic Masala', 'Lay\'s', '50 g', 20, 20, '/images/ref-lays-50g.jpg'],
    ['ref-lays-classic-50g', 'Lay\'s Classic Salted Chips', 'Lay\'s', '50 g', 20, 20],
    ['ref-lays-cream-onion-90g', 'Lay\'s American Style Cream & Onion', 'Lay\'s', '90 g', 48, 50],
    ['ref-kurkure-75g', 'Kurkure Masala Munch', 'Kurkure', '75 g', 20, 20],
    ['ref-bingo-mad-angles-72g', 'Bingo! Mad Angles Achaari Masti', 'Bingo!', '72 g', 20, 20],
    ['ref-pringles-107g', 'Pringles Original Potato Crisps', 'Pringles', '107 g', 109, 125],
    ['ref-doritos-82g', 'Doritos Nacho Cheese Tortilla Chips', 'Doritos', '82 g', 48, 50],
    ['ref-haldiram-aloo-bhujia-400g', 'Haldiram\'s Aloo Bhujia', 'Haldiram\'s', '400 g', 99, 110],
    ['ref-haldiram-khatta-400g', 'Haldiram\'s Khatta Meetha', 'Haldiram\'s', '400 g', 95, 105],
    ['ref-bikano-bikaneri-400g', 'Bikano Bikaneri Bhujia', 'Bikano', '400 g', 96, 110],
    ['ref-haldiram-moong-dal-200g', 'Haldiram\'s Salted Moong Dal', 'Haldiram\'s', '200 g', 55, 62],
    ['ref-haldiram-peanut-200g', 'Haldiram\'s Nut Cracker Peanuts', 'Haldiram\'s', '200 g', 52, 60],
    ['ref-act2-popcorn-99g', 'ACT II Golden Sizzle Popcorn', 'ACT II', '99 g', 35, 40],
    ['ref-4700bc-popcorn-110g', '4700BC Himalayan Salt Caramel Popcorn', '4700BC', '110 g', 119, 145],
    ['ref-parle-g-800g', 'Parle-G Original Glucose Biscuits', 'Parle', '800 g', 85, 95],
    ['ref-britannia-goodday-200g', 'Britannia Good Day Cashew Cookies', 'Britannia', '200 g', 40, 45],
    ['ref-britannia-marie-250g', 'Britannia Marie Gold Biscuits', 'Britannia', '250 g', 38, 42],
    ['ref-monaco-200g', 'Parle Monaco Salted Biscuits', 'Parle', '200 g', 38, 42],
    ['ref-krackjack-200g', 'Parle Krackjack Sweet & Salty', 'Parle', '200 g', 38, 42],
    ['ref-oreo-120g', 'Cadbury Oreo Vanilla Creme', 'Oreo', '120 g', 35, 40],
    ['ref-hide-seek-120g', 'Parle Hide & Seek Chocolate Chip', 'Parle', '120 g', 35, 40],
    ['ref-jimjam-138g', 'Britannia Treat Jim Jam', 'Britannia', '138 g', 35, 40],
    ['ref-lijjat-papad-200g', 'Lijjat Urad Papad', 'Lijjat', '200 g', 74, 82],
    ['ref-too-yumm-makhana-70g', 'Too Yumm! Foxnuts Tandoori', 'Too Yumm!', '70 g', 89, 105],
    ['ref-makino-nachos-60g', 'Makino Jalapeno Nachos', 'Makino', '60 g', 45, 55],
  ],
  'Cold Drinks & Juices': [
    ['ref-coke-750ml', 'Coca-Cola Soft Drink', 'Coca-Cola', '750 ml', 40, 45],
    ['ref-coke-zero-300ml', 'Coca-Cola Zero Sugar Can', 'Coca-Cola', '300 ml', 40, 40],
    ['ref-thums-up-750ml', 'Thums Up Strong Cola', 'Thums Up', '750 ml', 40, 45],
    ['ref-sprite-750ml', 'Sprite Lime-Flavoured Drink', 'Sprite', '750 ml', 40, 45],
    ['ref-pepsi-750ml', 'Pepsi Black / Classic Cola', 'Pepsi', '750 ml', 38, 45],
    ['ref-limca-750ml', 'Limca Lemon & Lime Drink', 'Limca', '750 ml', 40, 45],
    ['ref-fanta-750ml', 'Fanta Orange Drink', 'Fanta', '750 ml', 40, 45],
    ['ref-maaza-600ml', 'Maaza Mango Drink', 'Maaza', '600 ml', 38, 42],
    ['ref-slice-600ml', 'Slice Thick Mango Drink', 'Slice', '600 ml', 38, 42],
    ['ref-real-orange-1l', 'Real Fruit Power Orange Juice', 'Real', '1 L', 118, 135],
    ['ref-real-mixed-1l', 'Real Fruit Power Mixed Fruit', 'Real', '1 L', 118, 135],
    ['ref-tropicana-guava-1l', 'Tropicana Guava Delight', 'Tropicana', '1 L', 115, 130],
    ['ref-paperboat-aamras-250ml', 'Paper Boat Aamras', 'Paper Boat', '250 ml', 32, 35],
    ['ref-paperboat-coconut-200ml', 'Paper Boat Tender Coconut Water', 'Paper Boat', '200 ml', 48, 55],
    ['ref-raw-pressery-250ml', 'Raw Pressery Valencia Orange', 'Raw Pressery', '250 ml', 79, 95],
    ['ref-redbull-250ml', 'Red Bull Energy Drink', 'Red Bull', '250 ml', 120, 125],
    ['ref-monster-350ml', 'Monster Energy Ultra White', 'Monster', '350 ml', 125, 135],
    ['ref-sting-250ml', 'Sting Berry Blast Energy Drink', 'Sting', '250 ml', 20, 20],
    ['ref-schweppes-tonic-300ml', 'Schweppes Indian Tonic Water', 'Schweppes', '300 ml', 58, 65],
    ['ref-kinley-soda-750ml', 'Kinley Club Soda', 'Kinley', '750 ml', 20, 20],
    ['ref-bisleri-1l', 'Bisleri Mineral Water', 'Bisleri', '1 L', 20, 20],
    ['ref-perrier-330ml', 'Perrier Sparkling Natural Water', 'Perrier', '330 ml', 149, 170],
    ['ref-minute-maid-400ml', 'Minute Maid Pulpy Orange', 'Minute Maid', '400 ml', 30, 35],
    ['ref-appylizz-250ml', 'Appy Fizz Sparkling Apple', 'Appy Fizz', '250 ml', 20, 22],
    ['ref-roohafza-750ml', 'Hamdard Rooh Afza Sharbat', 'Hamdard', '750 ml', 165, 185],
  ],
  'Tea, Coffee & Health': [
    ['ref-tata-tea-500g', 'Tata Tea Gold', 'Tata Tea', '500 g', 265, 300, '/images/ref-tata-tea-500g.jpg'],
    ['ref-tata-premium-500g', 'Tata Tea Premium Desh Ki Chai', 'Tata Tea', '500 g', 239, 275],
    ['ref-red-label-500g', 'Brooke Bond Red Label Tea', 'Red Label', '500 g', 255, 290],
    ['ref-taj-mahal-250g', 'Brooke Bond Taj Mahal Tea', 'Taj Mahal', '250 g', 165, 185],
    ['ref-wagh-bakri-500g', 'Wagh Bakri Premium Leaf Tea', 'Wagh Bakri', '500 g', 259, 295],
    ['ref-lipton-green-25bags', 'Lipton Pure & Light Green Tea', 'Lipton', '25 bags', 155, 175],
    ['ref-tetley-green-25bags', 'Tetley Green Tea Lemon & Honey', 'Tetley', '25 bags', 149, 170],
    ['ref-organic-tulsi-25bags', 'Organic India Tulsi Green Tea', 'Organic India', '25 bags', 178, 205],
    ['ref-nescafe-classic-100g', 'Nescafe Classic Instant Coffee', 'Nescafe', '100 g', 345, 385],
    ['ref-nescafe-gold-100g', 'Nescafe Gold Blend Rich Coffee', 'Nescafe', '100 g', 549, 620],
    ['ref-bru-instant-100g', 'Bru Instant Coffee Pouch', 'Bru', '100 g', 219, 250],
    ['ref-davidoff-100g', 'Davidoff Rich Aroma Coffee', 'Davidoff', '100 g', 569, 650],
    ['ref-sleepy-owl-100g', 'Sleepy Owl Original Cold Brew Bags', 'Sleepy Owl', '5 bags', 199, 240],
    ['ref-blue-tokai-250g', 'Blue Tokai Attikan Estate Roast', 'Blue Tokai', '250 g', 489, 540],
    ['ref-bournvita-500g', 'Cadbury Bournvita Health Drink', 'Bournvita', '500 g', 239, 275],
    ['ref-horlicks-500g', 'Horlicks Classic Malt Refill', 'Horlicks', '500 g', 249, 285],
    ['ref-boost-500g', 'Boost Chocolate Energy Drink', 'Boost', '500 g', 245, 280],
    ['ref-ensure-400g', 'Ensure Vanilla Adult Nutrition', 'Ensure', '400 g', 649, 720],
    ['ref-protinex-400g', 'Protinex Original Rich Protein', 'Protinex', '400 g', 589, 660],
    ['ref-complan-500g', 'Complan Royale Chocolate', 'Complan', '500 g', 289, 330],
    ['ref-glucon-d-500g', 'Glucon-D Tangy Orange', 'Glucon-D', '500 g', 165, 190],
    ['ref-electral-21g', 'ORS Electral Powder Pack', 'Electral', '5 pcs', 98, 110],
    ['ref-chyawanprash-500g', 'Dabur Chyawanprash', 'Dabur', '500 g', 219, 250],
    ['ref-sugarfree-gold-100', 'Sugar Free Gold Pellets', 'Sugar Free', '100 tabs', 145, 165],
    ['ref-soy-milk-1l', 'Sofit Unsweetened Soya Milk', 'Sofit', '1 L', 129, 150],
  ],
  'Bakery & Sweet Tooth': [
    ['ref-dairy-milk-130g', 'Cadbury Dairy Milk Silk', 'Cadbury', '150 g', 175, 190, '/images/ref-dairy-milk-130g.jpg'],
    ['ref-silk-bubbly-120g', 'Cadbury Dairy Milk Silk Bubbly', 'Cadbury', '120 g', 165, 185],
    ['ref-kitkat-4finger', 'Nestle KitKat 4 Finger Wafer', 'Nestle', '38.5 g', 28, 30],
    ['ref-ferrero-16pcs', 'Ferrero Rocher Chocolates', 'Ferrero', '16 pcs', 549, 599],
    ['ref-lindt-100g', 'Lindt Excellence 70% Dark Chocolate', 'Lindt', '100 g', 379, 430],
    ['ref-amul-dark-150g', 'Amul Dark Chocolate 55%', 'Amul', '150 g', 110, 125],
    ['ref-5star-40g', 'Cadbury 5 Star 3D Bar', 'Cadbury', '42 g', 28, 30],
    ['ref-snickers-45g', 'Snickers Peanut Chocolate Bar', 'Snickers', '45 g', 48, 50],
    ['ref-britannia-cake-140g', 'Britannia Gobbles Fruit Cake', 'Britannia', '140 g', 45, 50],
    ['ref-choco-muffins-4pcs', 'The Baker\'s Dozen Choco Chip Muffins', 'Baker\'s Dozen', '4 pcs', 129, 150],
    ['ref-brownie-80g', 'Theobroma Dense Loaf Brownie', 'Theobroma', '1 pc', 115, 125],
    ['ref-croissant-2pcs', 'Bauli Moonfils Choco Croissant', 'Bauli', '47 g', 28, 30],
    ['ref-rusk-300g', 'Britannia Toastea Premium Rusk', 'Britannia', '300 g', 55, 65],
    ['ref-nankhatai-200g', 'Karachi Bakery Osmania Biscuits', 'Karachi', '200 g', 85, 95],
    ['ref-haldiram-gulab-1kg', 'Haldiram\'s Gulab Jamun Tin', 'Haldiram\'s', '1 kg', 239, 275],
    ['ref-haldiram-rasgulla-1kg', 'Haldiram\'s Rasgulla Tin', 'Haldiram\'s', '1 kg', 229, 265],
    ['ref-soan-papdi-250g', 'Haldiram\'s Elaichi Soan Papdi', 'Haldiram\'s', '250 g', 78, 90],
    ['ref-kaju-katli-200g', 'Bikano Kaju Katli Box', 'Bikano', '200 g', 249, 290],
    ['ref-kwality-vanilla-700ml', 'Kwality Wall\'s Vanilla Tub', 'Kwality Wall\'s', '700 ml', 165, 185],
    ['ref-amul-chocochip-750ml', 'Amul Choco Chips Ice Cream Tub', 'Amul', '750 ml', 195, 220],
    ['ref-baskin-mississippi-450ml', 'Baskin Robbins Mississippi Mud', 'Baskin Robbins', '450 ml', 359, 399],
    ['ref-magnum-almond-90ml', 'Magnum Almond Ice Cream Stick', 'Magnum', '80 ml', 95, 105],
    ['ref-cornetto-105ml', 'Kwality Wall\'s Cornetto Double Choco', 'Kwality Wall\'s', '105 ml', 45, 50],
    ['ref-lotus-biscoff-250g', 'Lotus Biscoff Caramelised Biscuits', 'Lotus', '250 g', 299, 350],
    ['ref-center-fresh-33g', 'Center Fresh Mint Gum Pouch', 'Perfetti', '33 g', 48, 50],
  ],
  'Sauces & Spreads': [
    ['ref-ketchup-950g', 'Kissan Fresh Tomato Ketchup', 'Kissan', '950 g', 129, 155, '/images/ref-ketchup-950g.jpg'],
    ['ref-heinz-ketchup-900g', 'Heinz Tomato Ketchup Bottle', 'Heinz', '900 g', 179, 210],
    ['ref-maggi-hot-sweet-500g', 'Maggi Hot & Sweet Tomato Chilli', 'Maggi', '500 g', 135, 155],
    ['ref-veeba-mayo-250g', 'Veeba Eggless Classic Mayonnaise', 'Veeba', '250 g', 79, 95],
    ['ref-funfoods-mayo-275g', 'Dr. Oetker FunFoods Veg Mayo', 'FunFoods', '275 g', 85, 99],
    ['ref-veeba-mint-mayo-250g', 'Veeba Mint Mayonnaise', 'Veeba', '250 g', 89, 105],
    ['ref-veeba-chipotle-290g', 'Veeba Southwest Chipotle Dressing', 'Veeba', '290 g', 129, 150],
    ['ref-chings-schezwan-250g', 'Ching\'s Secret Schezwan Chutney', 'Ching\'s', '250 g', 88, 100],
    ['ref-chings-soy-200g', 'Ching\'s Dark Soy Sauce', 'Ching\'s', '200 g', 54, 62],
    ['ref-chings-vinegar-170g', 'Ching\'s Chilli Vinegar', 'Ching\'s', '170 g', 49, 58],
    ['ref-tabasco-60ml', 'Tabasco Original Red Pepper Sauce', 'Tabasco', '60 ml', 229, 260],
    ['ref-sriracha-260g', 'Wingreens Farms Sriracha Sauce', 'Wingreens', '260 g', 159, 190],
    ['ref-nutella-350g', 'Nutella Hazelnut Cocoa Spread', 'Nutella', '350 g', 359, 410],
    ['ref-hersheys-choco-623g', 'Hershey\'s Chocolate Syrup', 'Hershey\'s', '623 g', 239, 275],
    ['ref-mother-mango-pickle-400g', 'Mother\'s Recipe Mango Pickle', 'Mother\'s Recipe', '400 g', 129, 150],
    ['ref-priya-lime-pickle-300g', 'Priya Cut Mango / Lime Pickle', 'Priya', '300 g', 99, 115],
    ['ref-delmonte-olive-pesto-190g', 'Barilla Basilico Pasta Sauce', 'Barilla', '400 g', 299, 349],
    ['ref-veeba-pizza-sauce-300g', 'Veeba Pizza & Pasta Sauce', 'Veeba', '300 g', 109, 125],
    ['ref-amul-cheese-spread-200g', 'Amul Creamy Cheese Spread', 'Amul', '200 g', 98, 110],
    ['ref-dlecta-cream-cheese-150g', 'D\'lecta Cream Cheese', 'D\'lecta', '150 g', 165, 190],
    ['ref-wingreens-garlic-dip-150g', 'Wingreens Farms Cheesy Garlic Dip', 'Wingreens', '150 g', 99, 120],
    ['ref-hummus-150g', 'Wingreens Classic Chickpea Hummus', 'Wingreens', '150 g', 129, 150],
    ['ref-sundrop-pb-462g', 'Sundrop Creamy Peanut Butter', 'Sundrop', '462 g', 175, 205],
    ['ref-mustard-sauce-250g', 'Veeba American Mustard Sauce', 'Veeba', '250 g', 95, 110],
    ['ref-tamarind-paste-200g', 'Dabur Hommade Tamarind Paste', 'Dabur', '200 g', 78, 90],
  ],
  'Cleaning & Household': [
    ['ref-surf-1kg', 'Surf Excel Easy Wash Detergent', 'Surf Excel', '1 kg', 124, 145],
    ['ref-surf-matic-2l', 'Surf Excel Matic Liquid Front Load', 'Surf Excel', '2 L', 399, 460],
    ['ref-ariel-matic-2kg', 'Ariel Matic Top Load Powder', 'Ariel', '2 kg', 429, 495],
    ['ref-tide-1kg', 'Tide Plus Jasmine & Rose', 'Tide', '1 kg', 119, 138],
    ['ref-comfort-860ml', 'Comfort After Wash Fabric Conditioner', 'Comfort', '860 ml', 219, 250],
    ['ref-vim-gel-750ml', 'Vim Dishwash Liquid Gel Lemon', 'Vim', '750 ml', 165, 190],
    ['ref-pril-gel-750ml', 'Pril Lime Dishwash Liquid', 'Pril', '750 ml', 169, 195],
    ['ref-vim-bar-3pcs', 'Vim Dishwash Bar Value Pack', 'Vim', '3 pcs', 64, 72],
    ['ref-lizol-2l', 'Lizol Disinfectant Floor Cleaner Citrus', 'Lizol', '2 L', 359, 415],
    ['ref-harpic-1l', 'Harpic Power Plus Toilet Cleaner', 'Harpic', '1 L', 199, 225],
    ['ref-harpic-bathroom-1l', 'Harpic Bathroom Cleaner Floral', 'Harpic', '1 L', 179, 205],
    ['ref-colin-500ml', 'Colin Glass & Surface Cleaner', 'Colin', '500 ml', 98, 112],
    ['ref-dettol-disinfectant-500ml', 'Dettol Antiseptic Liquid', 'Dettol', '550 ml', 219, 245],
    ['ref-scotch-brite-3pcs', 'Scotch-Brite Scrub Pad Pack', 'Scotch-Brite', '3 pcs', 75, 85],
    ['ref-garbage-bags-30', 'Shalimar Medium Garbage Bags', 'Shalimar', '30 pcs', 99, 120],
    ['ref-origami-tissue-100', 'Origami Face Tissue Box', 'Origami', '100 pulls', 89, 105],
    ['ref-kitchen-towel-2rolls', 'Origami Kitchen Towel Rolls', 'Origami', '2 rolls', 129, 150],
    ['ref-foil-9m', 'Hindalco Freshwrapp Aluminium Foil', 'Freshwrapp', '9 m', 89, 105],
    ['ref-cling-wrap-30m', 'Glad Cling Wrap Food Film', 'Glad', '30 m', 149, 175],
    ['ref-odonil-4pcs', 'Odonil Bathroom Air Freshener Mix', 'Odonil', '4 pcs', 179, 205],
    ['ref-godrej-aer-220ml', 'Godrej aer Spray Violet Valley', 'Godrej aer', '220 ml', 149, 175],
    ['ref-goodknight-refill-2', 'Good Knight Gold Flash Refill Twin', 'Good Knight', '2 pcs', 155, 175],
    ['ref-hit-400ml', 'HIT Crawling Insect Killer Spray', 'HIT', '400 ml', 199, 225],
    ['ref-duracell-aa-4', 'Duracell Alkaline AA Batteries', 'Duracell', '4 pcs', 159, 180],
    ['ref-vanish-800ml', 'Vanish Oxi Action Stain Remover', 'Vanish', '800 ml', 229, 265],
  ],
  'Personal Care & Bath': [
    ['ref-dove-340ml', 'Dove Intense Repair Shampoo', 'Dove', '340 ml', 265, 325, '/images/ref-dove-340ml.jpg'],
    ['ref-head-shoulders-340ml', 'Head & Shoulders Cool Menthol Shampoo', 'Head & Shoulders', '340 ml', 299, 365],
    ['ref-loreal-total-340ml', 'L\'Oreal Paris Total Repair 5 Shampoo', 'L\'Oreal', '340 ml', 319, 389],
    ['ref-dove-soap-4pcs', 'Dove Cream Beauty Bathing Bar', 'Dove', '4 x 100 g', 239, 275],
    ['ref-pears-soap-3pcs', 'Pears Pure & Gentle Soap', 'Pears', '3 x 125 g', 189, 220],
    ['ref-dettol-soap-4pcs', 'Dettol Original Soap Pack', 'Dettol', '4 x 125 g', 169, 195],
    ['ref-dettol-handwash-750ml', 'Dettol Original Handwash Refill', 'Dettol', '750 ml', 119, 145],
    ['ref-fiama-bodywash-250ml', 'Fiama Peach & Avocado Shower Gel', 'Fiama', '250 ml', 179, 225],
    ['ref-colgate-strong-200g', 'Colgate Strong Teeth Toothpaste', 'Colgate', '200 g', 115, 130],
    ['ref-sensodyne-150g', 'Sensodyne Fresh Mint Toothpaste', 'Sensodyne', '150 g', 215, 240],
    ['ref-oralb-brush-4', 'Oral-B CrissCross Toothbrush Pack', 'Oral-B', '4 pcs', 139, 165],
    ['ref-listerine-250ml', 'Listerine Cool Mint Mouthwash', 'Listerine', '250 ml', 155, 175],
    ['ref-nivea-rollon-50ml', 'Nivea Fresh Active Deodorant Roll-On', 'Nivea', '50 ml', 179, 215],
    ['ref-fogg-120ml', 'Fogg Napoleon Body Spray', 'Fogg', '120 ml', 189, 230],
    ['ref-nivea-lotion-400ml', 'Nivea Nourishing Body Lotion', 'Nivea', '400 ml', 319, 399],
    ['ref-vaseline-400ml', 'Vaseline Intensive Care Deep Moisture', 'Vaseline', '400 ml', 289, 355],
    ['ref-cetaphil-125ml', 'Cetaphil Gentle Skin Cleanser', 'Cetaphil', '125 ml', 359, 399],
    ['ref-minimalist-sunscreen-50g', 'Minimalist SPF 50 Sunscreen', 'Minimalist', '50 g', 379, 399],
    ['ref-garnier-facewash-100g', 'Garnier Bright Complete Face Wash', 'Garnier', '100 g', 165, 199],
    ['ref-parachute-oil-300ml', 'Parachute Pure Coconut Hair Oil', 'Parachute', '300 ml', 129, 145],
    ['ref-indulekha-100ml', 'Indulekha Bringha Hair Oil', 'Indulekha', '100 ml', 389, 432],
    ['ref-gillette-mach3-4', 'Gillette Mach3 Razor Cartridges', 'Gillette', '4 pcs', 499, 560],
    ['ref-whisper-ultra-30', 'Whisper Ultra Clean XL+ Pads', 'Whisper', '30 pcs', 299, 340],
    ['ref-stayfree-xl-28', 'Stayfree Secure Cottony XL Pads', 'Stayfree', '28 pcs', 229, 260],
    ['ref-johnson-cotton-buds-150', 'Johnson\'s Cotton Buds Pack', 'Johnson\'s', '150 pcs', 89, 105],
  ],
  'Baby Care': [
    ['ref-pampers-20', 'Pampers Active Baby Diapers (M)', 'Pampers', '20 pcs', 299, 349, '/images/ref-pampers-20.jpg'],
    ['ref-pampers-pants-l-32', 'Pampers All Round Protection Pants (L)', 'Pampers', '32 pcs', 549, 649],
    ['ref-huggies-m-22', 'Huggies Complete Comfort Pants (M)', 'Huggies', '22 pcs', 319, 375],
    ['ref-mamypoko-l-28', 'MamyPoko Pants Extra Absorb (L)', 'MamyPoko', '28 pcs', 459, 540],
    ['ref-pampers-wipes-72', 'Pampers Aloe Vera Baby Wipes', 'Pampers', '72 pcs', 169, 199],
    ['ref-huggies-wipes-72', 'Huggies Natural Care Baby Wipes', 'Huggies', '72 pcs', 159, 190],
    ['ref-johnsons-wash-500ml', 'Johnson\'s Top-to-Toe Baby Wash', 'Johnson\'s', '500 ml', 349, 399],
    ['ref-johnsons-shampoo-500ml', 'Johnson\'s No More Tears Baby Shampoo', 'Johnson\'s', '500 ml', 369, 425],
    ['ref-johnsons-lotion-500ml', 'Johnson\'s Baby Milk + Rice Lotion', 'Johnson\'s', '500 ml', 359, 415],
    ['ref-johnsons-oil-200ml', 'Johnson\'s Baby Massage Oil', 'Johnson\'s', '200 ml', 199, 230],
    ['ref-johnsons-powder-400g', 'Johnson\'s Baby Talc Powder', 'Johnson\'s', '400 g', 239, 275],
    ['ref-johnsons-soap-3pcs', 'Johnson\'s Baby Milk Soap Pack', 'Johnson\'s', '3 x 100 g', 189, 215],
    ['ref-himalaya-wash-400ml', 'Himalaya Gentle Baby Wash', 'Himalaya', '400 ml', 269, 315],
    ['ref-himalaya-cream-100g', 'Himalaya Diaper Rash Cream', 'Himalaya', '50 g', 129, 150],
    ['ref-sebamed-wash-200ml', 'Sebamed Baby Wash Extra Soft', 'Sebamed', '200 ml', 549, 610],
    ['ref-sebamed-lotion-200ml', 'Sebamed Baby Body Lotion', 'Sebamed', '200 ml', 519, 575],
    ['ref-cerelac-wheat-300g', 'Nestle Cerelac Wheat Apple', 'Nestle', '300 g', 269, 295],
    ['ref-cerelac-rice-300g', 'Nestle Cerelac Rice Stage 1', 'Nestle', '300 g', 255, 280],
    ['ref-nan-pro-1-400g', 'Nestle NAN PRO 1 Infant Formula', 'Nestle', '400 g', 789, 825],
    ['ref-lactogen-1-400g', 'Nestle Lactogen 1 Infant Formula', 'Nestle', '400 g', 435, 455],
    ['ref-chicco-wash-200ml', 'Chicco Baby Moments Tear Free Bath', 'Chicco', '200 ml', 229, 269],
    ['ref-mamaearth-lotion-200ml', 'Mamaearth Milky Soft Baby Lotion', 'Mamaearth', '200 ml', 299, 349],
    ['ref-mee-mee-bottle-250ml', 'Mee Mee Anti-Colic Feeding Bottle', 'Mee Mee', '250 ml', 199, 245],
    ['ref-chicco-toothpaste-50ml', 'Chicco Strawberry Baby Toothpaste', 'Chicco', '50 ml', 169, 199],
    ['ref-dettol-laundry-500ml', 'Mee Mee Mild Baby Liquid Detergent', 'Mee Mee', '500 ml', 219, 260],
  ],
  'Frozen & Non-Veg': [
    ['ref-peas-500g', 'Safal Frozen Green Peas', 'Safal', '500 g', 110, 130, '/images/ref-peas-500g.jpg'],
    ['ref-safal-corn-500g', 'Safal Frozen Sweet Corn', 'Safal', '500 g', 99, 120],
    ['ref-mccain-fries-420g', 'McCain French Fries', 'McCain', '420 g', 129, 150],
    ['ref-mccain-smiles-415g', 'McCain Smiles Crispy Potatoes', 'McCain', '415 g', 145, 170],
    ['ref-mccain-aloo-tikki-400g', 'McCain Aloo Tikki', 'McCain', '400 g', 119, 140],
    ['ref-mccain-cheese-shotz-250g', 'McCain Cheese Shotz', 'McCain', '250 g', 149, 175],
    ['ref-mccain-veggie-nuggets-325g', 'McCain Veggie Nuggets', 'McCain', '325 g', 145, 170],
    ['ref-godrej-yummiez-nuggets-400g', 'Godrej Yummiez Chicken Nuggets', 'Yummiez', '400 g', 239, 280],
    ['ref-godrej-yummiez-popcorn-400g', 'Godrej Yummiez Chicken Popcorn', 'Yummiez', '400 g', 249, 295],
    ['ref-itc-chicken-seekh-300g', 'ITC Master Chef Chicken Seekh Kebab', 'ITC Master Chef', '300 g', 219, 260],
    ['ref-licious-curry-cut-500g', 'Fresh Chicken Curry Cut (Skinless)', 'Licious', '500 g', 179, 215],
    ['ref-licious-breast-450g', 'Fresh Chicken Breast Boneless', 'Licious', '450 g', 239, 280],
    ['ref-licious-drumsticks-500g', 'Chicken Tangdi / Drumsticks', 'Licious', '500 g', 219, 260],
    ['ref-licious-mutton-500g', 'Goat Curry Cut (Mutton)', 'Licious', '500 g', 489, 550],
    ['ref-licious-rohu-500g', 'Freshwater Rohu Fish Curry Cut', 'Licious', '500 g', 239, 285],
    ['ref-licious-prawns-250g', 'Cleaned & Deveined Prawns', 'Licious', '250 g', 269, 315],
    ['ref-prasuma-chicken-momos-24pcs', 'Prasuma Original Chicken Momos', 'Prasuma', '24 pcs', 269, 310],
    ['ref-prasuma-veg-momos-24pcs', 'Prasuma Spicy Veg Momos', 'Prasuma', '24 pcs', 229, 265],
    ['ref-id-malabar-parotta-400g', 'iD Fresh Malabar Parotta (5 pcs)', 'iD Fresh', '400 g', 88, 99],
    ['ref-id-wheat-parotta-350g', 'iD Fresh Wheat Lachha Paratha', 'iD Fresh', '350 g', 94, 105],
    ['ref-sausage-250g', 'Sumeru Chicken Breakfast Sausages', 'Sumeru', '250 g', 179, 210],
    ['ref-salami-200g', 'Meatzza Chicken Pepper Salami', 'Meatzza', '200 g', 169, 199],
    ['ref-amul-mix-veg-500g', 'Safal Frozen Mixed Vegetables', 'Safal', '500 g', 95, 115],
    ['ref-spring-rolls-300g', 'ITC Master Chef Veg Spring Rolls', 'ITC Master Chef', '300 g', 169, 199],
    ['ref-fish-fingers-300g', 'Gadre Crispy Fish Fingers', 'Gadre', '300 g', 229, 270],
  ],
};

const INSTAMART_CATEGORY_SEEDS: Record<InstamartCategory, CompactSeed[]> = {
  'Fresh Produce & Herbs': [
    ['im-plum-tomato-500g', 'Desi Vine Tomato', 'Swiggy Farms', '500 g', 30, 38, '/images/im-plum-tomato-500g.jpg'],
    ['im-shallot-500g', 'Sambar Onion (Shallots)', 'Swiggy Farms', '500 g', 46, 58],
    ['im-baby-potato-500g', 'Baby Potato Pack', 'Swiggy Farms', '500 g', 34, 42],
    ['im-avocado-1pc', 'Imported Hass Avocado', 'Swiggy Farms', '1 pc', 119, 149],
    ['im-kiwi-3pcs', 'Zespri Green Kiwi', 'Zespri', '3 pcs', 135, 165],
    ['im-blueberry-125g', 'Fresh Blueberries Punnet', 'BerryFresh', '125 g', 199, 240],
    ['im-broccoli-250g', 'Hydroponic Broccoli Florets', 'GreenHarvest', '250 g', 68, 85],
    ['im-lettuce-200g', 'Crisp Iceberg Lettuce', 'GreenHarvest', '200 g', 55, 70],
    ['im-mint-100g', 'Fresh Pudina (Mint Leaves)', 'Swiggy Farms', '100 g', 14, 20],
    ['im-curry-leaves-50g', 'Aromatic Curry Leaves', 'Swiggy Farms', '50 g', 12, 18],
    ['im-zucchini-300g', 'Green Zucchini', 'GreenHarvest', '300 g', 58, 72],
    ['im-red-bell-pepper-2pcs', 'Red & Yellow Bell Pepper Duo', 'GreenHarvest', '2 pcs', 89, 110],
  ],
  'Milk, Cheese & Bakery': [
    ['im-nandini-milk-1l', 'Nandini GoodLife Toned Milk', 'Nandini', '1 L', 56, 58, '/images/im-nandini-milk-1l.jpg'],
    ['im-akshayakalpa-milk-500ml', 'Akshayakalpa Organic Cow Milk', 'Akshayakalpa', '500 ml', 42, 45],
    ['im-milky-mist-paneer-200g', 'Milky Mist Farm Fresh Paneer', 'Milky Mist', '200 g', 96, 105],
    ['im-britannia-cheese-200g', 'Britannia Cheese Slices (10 pcs)', 'Britannia', '200 g', 139, 150],
    ['im-dlecta-cream-cheese-150g', 'Dlecta Cream Cheese Tub', 'Dlecta', '150 g', 175, 195],
    ['im-milky-mist-curd-400g', 'Milky Mist Set Curd', 'Milky Mist', '400 g', 38, 42],
    ['im-harvest-multigrain-400g', 'Harvest Gold Multigrain Bread', 'Harvest Gold', '400 g', 55, 60],
    ['im-english-oven-sourdough-300g', 'English Oven Country Sourdough', 'English Oven', '300 g', 95, 110],
    ['im-the-bakers-dozen-bun-4pcs', 'The Bakers Dozen Brioche Buns', 'Bakers Dozen', '4 pcs', 89, 99],
    ['im-keggs-free-range-6pcs', 'Keggs Free-Range Brown Eggs', 'Keggs', '6 pcs', 78, 88],
    ['im-go-mozzarella-200g', 'Go Mozzarella Diced Cheese', 'Go Cheese', '200 g', 129, 145],
    ['im-wingreens-lassi-200ml', 'Raw Pressery Mango Smoothie', 'Raw Pressery', '200 ml', 65, 75],
  ],
  'Grains, Pulses & Oils': [
    ['im-24mantra-atta-5kg', '24 Mantra Organic Whole Wheat Atta', '24 Mantra', '5 kg', 315, 355],
    ['im-rajdhani-besan-1kg', 'Rajdhani Fine Gram Flour (Besan)', 'Rajdhani', '1 kg', 105, 120],
    ['im-daawat-basmati-5kg', 'Daawat Rozana Super Basmati Rice', 'Daawat', '5 kg', 449, 520],
    ['im-sona-masoori-5kg', 'Deccan Sona Masoori Raw Rice', 'Deccan', '5 kg', 329, 380],
    ['im-tata-sampann-toor-1kg', 'Tata Sampann Unpolished Toor Dal', 'Tata Sampann', '1 kg', 179, 205],
    ['im-tata-sampann-moong-1kg', 'Tata Sampann Yellow Moong Dal', 'Tata Sampann', '1 kg', 155, 180],
    ['im-borges-olive-oil-1l', 'Borges Extra Virgin Olive Oil', 'Borges', '1 L', 1099, 1399],
    ['im-saffola-gold-1l', 'Saffola Gold Blended Oil Pouch', 'Saffola', '1 L', 179, 205],
    ['im-dhara-mustard-1l', 'Dhara Kachi Ghani Mustard Oil', 'Dhara', '1 L', 165, 190],
    ['im-patanjali-ghee-500ml', 'Patanjali Pure Cow Ghee Jar', 'Patanjali', '500 ml', 339, 375],
    ['im-organic-quinoa-500g', 'True Elements White Quinoa', 'True Elements', '500 g', 189, 230],
    ['im-tata-poha-500g', 'Tata Sampann Thick Poha', 'Tata Sampann', '500 g', 48, 56],
  ],
  'Spices, Nuts & Seeds': [
    ['im-everest-garam-100g', 'Everest Garam Masala', 'Everest', '100 g', 86, 98],
    ['im-mdh-chana-masala-100g', 'MDH Chana Masala', 'MDH', '100 g', 82, 92],
    ['im-catch-black-pepper-100g', 'Catch Tellicherry Black Pepper', 'Catch', '100 g', 129, 148],
    ['im-suhana-paneer-makhanwala-50g', 'Suhana Paneer Makhanwala Mix', 'Suhana', '50 g', 48, 55],
    ['im-happilo-almonds-200g', 'Happilo California Almonds', 'Happilo', '200 g', 219, 275],
    ['im-happilo-cashews-200g', 'Happilo Whole W240 Cashews', 'Happilo', '200 g', 249, 299],
    ['im-nutraj-walnuts-200g', 'Nutraj Kashmiri Walnut Kernels', 'Nutraj', '200 g', 289, 350],
    ['im-true-elements-chia-150g', 'True Elements Raw Chia Seeds', 'True Elements', '150 g', 129, 160],
    ['im-true-elements-pumpkin-150g', 'True Elements Roasted Pumpkin Seeds', 'True Elements', '150 g', 139, 175],
    ['im-organic-turmeric-200g', '24 Mantra Organic Haldi Powder', '24 Mantra', '200 g', 78, 92],
    ['im-catch-jeera-200g', 'Catch Whole Cumin (Jeera)', 'Catch', '200 g', 115, 135],
    ['im-keya-oregano-40g', 'Keya Italian Oregano Shaker', 'Keya', '40 g', 89, 99],
  ],
  'Morning Cereals & Noodles': [
    ['im-kelloggs-muesli-500g', "Kellogg's Fruit & Nut Muesli", "Kellogg's", '500 g', 299, 345, '/images/im-kelloggs-muesli-500g.jpg'],
    ['im-yoga-bar-muesli-400g', 'Yoga Bar Dark Chocolate Oats', 'Yoga Bar', '400 g', 219, 260],
    ['im-quaker-rolled-oats-1kg', 'Quaker Rolled Oats Jar', 'Quaker', '1 kg', 189, 215],
    ['im-nissin-cup-noodles-70g', 'Nissin Mazedaar Masala Cup Noodles', 'Nissin', '70 g', 48, 50],
    ['im-samyang-ramen-140g', 'Samyang Buldak Hot Chicken Ramen', 'Samyang', '140 g', 135, 150],
    ['im-wai-wai-75g', 'Wai Wai Ready-to-Eat Noodles (Pack of 4)', 'Wai Wai', '300 g', 56, 60],
    ['im-mtr-rava-idli-500g', 'MTR Rava Idli Instant Mix', 'MTR', '500 g', 118, 130],
    ['im-gits-khaman-dhokla-180g', 'Gits Instant Khaman Dhokla Mix', 'Gits', '180 g', 68, 75],
    ['im-bagrrys-bran-400g', "Bagrry's Crunchy Wheat Bran", "Bagrry's", '400 g', 165, 185],
    ['im-pintola-granola-400g', 'Pintola High Protein Granola', 'Pintola', '400 g', 249, 299],
    ['im-ching-schezwan-noodles-240g', "Ching's Secret Schezwan Noodles", "Ching's", '240 g', 58, 65],
    ['im-slurrp-millet-pancake-150g', 'Slurrp Farm Millet Pancake Mix', 'Slurrp Farm', '150 g', 139, 165],
  ],
  'Chips, Namkeen & Popcorn': [
    ['im-pringles-original-107g', 'Pringles Original Potato Crisps', 'Pringles', '107 g', 105, 120],
    ['im-doritos-nacho-150g', 'Doritos Nacho Cheese Tortilla Chips', 'Doritos', '150 g', 85, 95],
    ['im-too-yumm-multigrain-65g', 'Too Yumm Multigrain Chips', 'Too Yumm', '65 g', 35, 40],
    ['im-bikaji-bhujia-400g', 'Bikaji Bikaneri Bhujia', 'Bikaji', '400 g', 112, 128],
    ['im-haldiram-aloo-bhujia-400g', "Haldiram's Aloo Bhujia", "Haldiram's", '400 g', 99, 115],
    ['im-4700bc-popcorn-125g', '4700BC Himalayan Salt Caramel Popcorn', '4700BC', '125 g', 129, 150],
    ['im-act2-butter-popcorn-90g', 'ACT II Golden Sizzle Popcorn', 'ACT II', '90 g', 38, 42],
    ['im-makino-jalapeno-150g', 'Makino Jalapeno Corn Nachos', 'Makino', '150 g', 79, 95],
    ['im-tagz-popped-chips-50g', 'TagZ Masala Popped Potato Chips', 'TagZ', '50 g', 45, 50],
    ['im-chitale-bakarwadi-200g', 'Chitale Bandhu Bakarwadi', 'Chitale', '200 g', 78, 85],
    ['im-cornitos-tikka-150g', 'Cornitos Tikka Masala Nachos', 'Cornitos', '150 g', 82, 95],
    ['im-makhana-peri-peri-60g', 'Farmley Peri Peri Roasted Makhana', 'Farmley', '60 g', 95, 115],
  ],
  'Sodas, Energy & Fruit Drinks': [
    ['im-redbull-250ml', 'Red Bull Energy Drink Can', 'Red Bull', '250 ml', 115, 125],
    ['im-monster-ultra-355ml', 'Monster Energy Zero Ultra Can', 'Monster', '355 ml', 115, 125],
    ['im-schweppes-tonic-300ml', 'Schweppes Indian Tonic Water', 'Schweppes', '300 ml', 60, 65],
    ['im-sepoy-ginger-ale-200ml', 'Sepoy & Co. Spiced Ginger Ale', 'Sepoy & Co.', '200 ml', 85, 95],
    ['im-paperboat-aamras-250ml', 'Paper Boat Aamras Mango Drink', 'Paper Boat', '250 ml', 32, 35],
    ['im-raw-pressery-valencia-250ml', 'Raw Pressery Valencia Orange Juice', 'Raw Pressery', '250 ml', 89, 100],
    ['im-tropicana-cranberry-1l', 'Tropicana Cranberry Delight', 'Tropicana', '1 L', 129, 145],
    ['im-gatorade-blue-500ml', 'Gatorade Blue Bolt Sports Drink', 'Gatorade', '500 ml', 48, 50],
    ['im-himalayan-sparkling-750ml', 'Himalayan Sparkling Natural Water', 'Himalayan', '750 ml', 95, 110],
    ['im-b-natural-guava-1l', 'B Natural Pink Guava Juice', 'B Natural', '1 L', 108, 125],
    ['im-limca-750ml', 'Limca Lemon-Lime Soda', 'Limca', '750 ml', 38, 40],
    ['im-ocean-peach-500ml', 'Ocean Fruit Water Peach', 'Ocean', '500 ml', 54, 60],
  ],
  'Gourmet Coffee & Teas': [
    ['im-blue-tokai-attikan-250g', 'Blue Tokai Attikan Estate Ground Coffee', 'Blue Tokai', '250 g', 475, 520],
    ['im-sleepy-owl-coldbrew-5pk', 'Sleepy Owl Original Cold Brew Packs', 'Sleepy Owl', '5 packs', 199, 225],
    ['im-davidoff-rich-aroma-100g', 'Davidoff Rich Aroma Instant Coffee', 'Davidoff', '100 g', 495, 560],
    ['im-rage-creamy-vanilla-50g', 'Rage Coffee Creamy Vanilla Jar', 'Rage Coffee', '50 g', 279, 329],
    ['im-vahdam-masala-chai-100g', "Vahdam India's Original Masala Chai", 'Vahdam', '100 g', 249, 299],
    ['im-twinnings-earl-grey-25bags', 'Twinings Earl Grey Tea Bags', 'Twinings', '25 bags', 245, 275],
    ['im-organic-india-tulsi-25bags', 'Organic India Tulsi Green Tea', 'Organic India', '25 bags', 165, 185],
    ['im-wagh-bakri-500g', 'Wagh Bakri Premium Leaf Tea', 'Wagh Bakri', '500 g', 245, 270],
    ['im-nescafe-gold-100g', 'Nescafe Gold Blend Rich & Smooth', 'Nescafe', '100 g', 549, 625],
    ['im-typhoo-chamomile-25bags', 'Typhoo Chamomile Infusion Bags', 'Typhoo', '25 bags', 219, 250],
    ['im-continental-xtra-200g', 'Continental Xtra Instant Coffee', 'Continental', '200 g', 269, 315],
    ['im-girnar-cardamom-10pk', 'Girnar Instant Cardamom Chai Premix', 'Girnar', '10 sachets', 135, 150],
  ],
  'Chocolates, Mithai & Ice Cream': [
    ['im-lindt-excellence-70-100g', 'Lindt Excellence 70% Dark Chocolate', 'Lindt', '100 g', 399, 450],
    ['im-ferrero-rocher-16pcs', 'Ferrero Rocher Hazelnut Pralines', 'Ferrero', '16 pcs', 525, 575],
    ['im-toblerone-milk-100g', 'Toblerone Swiss Milk Chocolate', 'Toblerone', '100 g', 199, 230],
    ['im-amul-dark-55-150g', 'Amul Dark 55% Chocolate Bar', 'Amul', '150 g', 115, 125],
    ['im-baskin-robbins-praline-450ml', "Baskin Robbins Pralines 'n Cream Tub", 'Baskin Robbins', '450 ml', 349, 399],
    ['im-nic-roasted-almond-500ml', 'NIC Roasted Almond Ice Cream Tub', 'NIC', '500 ml', 315, 360],
    ['im-havmor-belgian-dark-700ml', 'Havmor Belgian Dark Chocolate Tub', 'Havmor', '700 ml', 259, 295],
    ['im-haldiram-gulab-jamun-1kg', "Haldiram's Tin Gulab Jamun", "Haldiram's", '1 kg', 239, 270],
    ['im-haldiram-kaju-katli-200g', "Haldiram's Royal Kaju Katli Box", "Haldiram's", '200 g', 269, 300],
    ['im-chitale-mango-barfi-250g', 'Chitale Mango Barfi Pack', 'Chitale', '250 g', 195, 220],
    ['im-galaxy-smooth-milk-110g', 'Galaxy Smooth Milk Chocolate', 'Galaxy', '110 g', 139, 160],
    ['im-lotus-biscoff-250g', 'Lotus Biscoff Caramelised Biscuits', 'Lotus', '250 g', 295, 340],
  ],
  'Dips, Jams & Condiments': [
    ['im-wingreens-garlic-dip-150g', 'Wingreens Cheesy Garlic Dip', 'Wingreens', '150 g', 89, 99],
    ['im-veeba-chipotle-290g', 'Veeba Southwest Chipotle Dressing', 'Veeba', '290 g', 119, 139],
    ['im-kikkoman-soy-250ml', 'Kikkoman Naturally Brewed Soy Sauce', 'Kikkoman', '250 ml', 249, 285],
    ['im-masterchow-chilli-oil-175g', 'MasterChow Chilli Garlic Oil', 'MasterChow', '175 g', 229, 260],
    ['im-bonne-maman-strawberry-370g', 'Bonne Maman Strawberry Conserve', 'Bonne Maman', '370 g', 375, 425],
    ['im-pintola-peanut-butter-350g', 'Pintola All Natural Peanut Butter', 'Pintola', '350 g', 169, 199],
    ['im-nutella-hazelnut-350g', 'Nutella Hazelnut Cocoa Spread', 'Nutella', '350 g', 349, 385],
    ['im-barilla-arrabbiata-400g', 'Barilla Arrabbiata Pasta Sauce', 'Barilla', '400 g', 299, 345],
    ['im-heinz-tomato-ketchup-450g', 'Heinz Tomato Ketchup Squeeze', 'Heinz', '450 g', 155, 175],
    ['im-mother-recipe-mango-pickle-400g', "Mother's Recipe Mango Pickle", "Mother's Recipe", '400 g', 119, 135],
    ['im-disano-mustard-250g', 'DiSano Dijon Mustard Sauce', 'DiSano', '250 g', 139, 165],
    ['im-dabur-honey-500g', 'Dabur Pure Honey Squeezy', 'Dabur', '500 g', 219, 250],
  ],
  'Home Hygiene & Laundry': [
    ['im-ariel-matic-front-2kg', 'Ariel Matic Front Load Detergent', 'Ariel', '2 kg', 439, 510],
    ['im-surf-excel-liquid-1l', 'Surf Excel Matic Liquid Refill', 'Surf Excel', '1 L', 215, 245],
    ['im-comfort-fabric-860ml', 'Comfort Morning Fresh Fabric Conditioner', 'Comfort', '860 ml', 225, 260],
    ['im-vim-anti-smell-750ml', 'Vim Anti-Smell Dishwash Gel', 'Vim', '750 ml', 165, 190],
    ['im-finish-dishwasher-tabs-24pk', 'Finish Quantum Dishwasher Tablets', 'Finish', '24 pcs', 549, 640],
    ['im-lizol-citrus-1l', 'Lizol Citrus Disinfectant Floor Cleaner', 'Lizol', '1 L', 209, 239],
    ['im-harpic-power-1l', 'Harpic Power Plus Toilet Cleaner', 'Harpic', '1 L', 195, 220],
    ['im-colin-glass-500ml', 'Colin Glass & Surface Cleaner', 'Colin', '500 ml', 99, 115],
    ['im-origami-kitchen-towel-4pk', 'Origami So Soft Kitchen Towel Rolls', 'Origami', '4 rolls', 219, 255],
    ['im-scotch-brite-scrub-3pk', 'Scotch-Brite Heavy Duty Scrub Pads', 'Scotch-Brite', '3 pcs', 75, 85],
    ['im-odonil-bathroom-mix-4pk', 'Odonil Bathroom Air Freshener Mix', 'Odonil', '4 pcs', 175, 199],
    ['im-good-knight-gold-refill-2pk', 'Good Knight Gold Flash Refill Twin', 'Good Knight', '2 pcs', 149, 170],
  ],
  'Skin, Hair & Grooming': [
    ['im-cetaphil-cleanser-250ml', 'Cetaphil Gentle Skin Cleanser', 'Cetaphil', '250 ml', 549, 610, '/images/im-cetaphil-cleanser-250ml.jpg'],
    ['im-minimalist-niacinamide-30ml', 'Minimalist Niacinamide 10% Serum', 'Minimalist', '30 ml', 549, 599],
    ['im-neutrogena-sunscreen-88ml', 'Neutrogena Ultra Sheer SPF 50+ Sunblock', 'Neutrogena', '88 ml', 629, 715],
    ['im-loreal-hyaluron-shampoo-340ml', "L'Oreal Paris Hyaluron Moisture Shampoo", "L'Oreal", '340 ml', 359, 429],
    ['im-dove-intense-repair-340ml', 'Dove Intense Repair Shampoo', 'Dove', '340 ml', 315, 365],
    ['im-nivea-body-lotion-400ml', 'Nivea Nourishing Body Milk Lotion', 'Nivea', '400 ml', 349, 425],
    ['im-pears-pure-gentle-3pk', 'Pears Pure & Gentle Bathing Bars', 'Pears', '3 x 125 g', 189, 220],
    ['im-gillette-mach3-4pk', 'Gillette Mach 3 Razor Cartridges', 'Gillette', '4 pcs', 489, 550],
    ['im-colgate-total-150g', 'Colgate Total Advanced Health Paste', 'Colgate', '150 g', 129, 145],
    ['im-listerine-cool-mint-250ml', 'Listerine Cool Mint Mouthwash', 'Listerine', '250 ml', 159, 180],
    ['im-whisper-ultra-clean-30pk', 'Whisper Ultra Clean XL+ Pads', 'Whisper', '30 pads', 319, 360],
    ['im-plum-green-tea-facewash-100ml', 'Plum Green Tea Pore Cleansing Face Wash', 'Plum', '100 ml', 289, 345],
  ],
  'Mom, Baby & Diapers': [
    ['im-pampers-pants-l-64', 'Pampers Active Baby Pants (Large)', 'Pampers', '64 pcs', 999, 1199],
    ['im-mamypoko-extra-absorb-m-54', 'MamyPoko Pants Extra Absorb (Medium)', 'MamyPoko', '54 pcs', 649, 779, '/images/im-mamypoko-extra-absorb-m-54.jpg'],
    ['im-huggies-wonder-xl-42', 'Huggies Wonder Pants (XL)', 'Huggies', '42 pcs', 689, 799],
    ['im-sebamed-baby-wash-200ml', 'Sebamed Baby Wash Extra Soft', 'Sebamed', '200 ml', 549, 610],
    ['im-cetaphil-baby-lotion-400ml', 'Cetaphil Baby Daily Lotion Shea Butter', 'Cetaphil Baby', '400 ml', 769, 860],
    ['im-mother-sparsh-water-wipes-72', 'Mother Sparsh 99% Pure Water Wipes', 'Mother Sparsh', '72 wipes', 219, 260],
    ['im-cerelac-wheat-apple-300g', 'Nestle Cerelac Wheat Apple Stage 1', 'Nestle', '300 g', 275, 295],
    ['im-similac-advance-1-400g', 'Similac Advance Infant Formula Stage 1', 'Similac', '400 g', 799, 845],
    ['im-johnson-baby-oil-200ml', "Johnson's Baby Massage Oil", "Johnson's", '200 ml', 215, 240],
    ['im-himalaya-diaper-cream-50g', 'Himalaya Baby Diaper Rash Cream', 'Himalaya', '50 g', 129, 150],
    ['im-chicco-pacifier-2pk', 'Chicco Physio Soft Silicone Pacifier', 'Chicco', '2 pcs', 349, 399],
    ['im-slurrp-ragi-cereal-200g', 'Slurrp Farm Ragi & Banana Cereal', 'Slurrp Farm', '200 g', 229, 265],
  ],
  'Meats, Seafood & Frozen': [
    ['im-freshtohome-chicken-500g', 'FreshToHome Tender Chicken Curry Cut', 'FreshToHome', '500 g', 185, 225],
    ['im-freshtohome-prawns-250g', 'FreshToHome Jumbo Cleaned Prawns', 'FreshToHome', '250 g', 279, 329],
    ['im-licious-chicken-keema-450g', 'Licious Chicken Keema (Mince)', 'Licious', '450 g', 249, 289],
    ['im-licious-mutton-boneless-450g', 'Licious Goat Boneless Cubes', 'Licious', '450 g', 549, 619],
    ['im-zorabian-chicken-wings-500g', 'Zorabian Fresh Chicken Wings', 'Zorabian', '500 g', 175, 205],
    ['im-mccain-smilies-415g', 'McCain Potato Smiles Crispy', 'McCain', '415 g', 139, 160],
    ['im-mccain-french-fries-420g', 'McCain Classic French Fries', 'McCain', '420 g', 129, 149],
    ['im-yummiez-chicken-nuggets-400g', 'Godrej Yummiez Chicken Nuggets', 'Yummiez', '400 g', 229, 265],
    ['im-yummiez-cheese-corn-320g', 'Godrej Yummiez Cheese Corn Nuggets', 'Yummiez', '320 g', 189, 220],
    ['im-prasuma-pork-momos-24pcs', 'Prasuma Pork Bao & Dimsums', 'Prasuma', '24 pcs', 299, 345],
    ['im-safal-green-peas-500g', 'Safal Frozen Sweet Green Peas', 'Safal', '500 g', 105, 125],
    ['im-kewpie-edamame-400g', 'Frozen Shelled Edamame Beans', 'GreenHarvest', '400 g', 239, 280],
  ],
};

export function getGuestSeedBySku(externalSkuId: string): ReferenceSeed | null {
  return (
    REFERENCE_SEEDS.find((s) => s.sku === externalSkuId) ??
    INSTAMART_REFERENCE_SEEDS.find((s) => s.sku === externalSkuId) ??
    null
  );
}

const REFERENCE_SEEDS: ReferenceSeed[] = ZEPTO_CATEGORIES.flatMap((category) =>
  CATEGORY_CATALOG_SEEDS[category].map(([sku, name, brand, packSize, price, mrp, imageUrl]) => ({
    sku,
    name,
    brand,
    category,
    packSize,
    price,
    mrp,
    imageUrl: imageUrl ?? `/sku-art/${encodeURIComponent(sku)}.svg`,
  })),
);

const INSTAMART_REFERENCE_SEEDS: ReferenceSeed[] = INSTAMART_CATEGORIES.flatMap((category) =>
  INSTAMART_CATEGORY_SEEDS[category].map(([sku, name, brand, packSize, price, mrp, imageUrl]) => ({
    sku,
    name,
    brand,
    category,
    packSize,
    price,
    mrp,
    imageUrl: imageUrl ?? `/sku-art/${encodeURIComponent(sku)}.svg`,
  })),
);

function getSeedsForProvider(provider: ProviderId): ReferenceSeed[] {
  return provider === 'instamart' ? INSTAMART_REFERENCE_SEEDS : REFERENCE_SEEDS;
}

function buildOffer(
  provider: ProviderId,
  item: {
    sku: string;
    name: string;
    brand: string;
    category: string;
    packSize: string;
    price: number;
    mrp: number;
    imageUrl: string;
  },
  priceSource: 'near_real' | 'reference',
  priceUpdatedAt: string | null,
): ProductOffer {
  const unit = computeUnitPrice(item.price, item.packSize);
  const now = new Date().toISOString();
  return {
    id: `${provider}-${item.sku}`,
    provider,
    externalSkuId: item.sku,
    canonicalGroupId: `${provider}-${item.sku}`,
    name: item.name,
    brand: item.brand,
    category: item.category,
    packSize: item.packSize,
    unitLabel: unit.unitLabel,
    unitPrice: unit.unitPrice,
    mrp: item.mrp,
    sellingPrice: item.price,
    discountPct: computeDiscountPct(item.mrp, item.price),
    stockStatus: 'in_stock',
    availableQty: null,
    maxPurchasableQty: 10,
    lowStockLabel: null,
    etaMinutes: PROVIDER_META[provider].baseEtaMinutes,
    imageUrl: item.imageUrl,
    deepLinkUrl:
      provider === 'instamart'
        ? 'https://www.swiggy.com/instamart'
        : 'https://www.zeptonow.com/',
    sourceType: 'live_mcp',
    priceSource,
    priceUpdatedAt,
    fetchedAt: now,
    externalMeta: null,
  };
}

const ALL_VIEW_PAGE_SIZE = 70;

export function buildGuestCatalog(params: {
  provider: ProviderId;
  snapshots: PublicPriceSnapshot[];
  q?: string;
  category?: string;
  page?: number;
}): {
  groups: ProductGroup[];
  categories: string[];
  categoryCounts: Record<string, number>;
  priceSource: 'near_real' | 'reference';
  page: number;
  hasMore: boolean;
} {
  const qLower = params.q?.trim().toLowerCase() ?? '';
  const catLower = params.category?.trim().toLowerCase() ?? '';
  const providerCategories = getProviderCategories(params.provider);
  const allowedCategorySet = new Set(providerCategories.map((c) => c.toLowerCase()));
  const scopedSnapshots = params.snapshots.filter((s) =>
    allowedCategorySet.has(s.category.toLowerCase()),
  );
  const providerSeeds = getSeedsForProvider(params.provider);
  const useSnapshots = scopedSnapshots.length > 0;
  const priceSource: 'near_real' | 'reference' = useSnapshots ? 'near_real' : 'reference';
  const page = Number.isFinite(params.page) && (params.page ?? 0) >= 0 ? Math.floor(params.page ?? 0) : 0;

  const snapshotMap = new Map(scopedSnapshots.map((s) => [s.externalSkuId, s]));
  const allOffers: ProductOffer[] = useSnapshots
    ? [
        ...scopedSnapshots.map((s) =>
          buildOffer(
            params.provider,
            {
              sku: s.externalSkuId,
              name: s.name,
              brand: s.brand,
              category: s.category,
              packSize: s.packSize,
              price: s.price,
              mrp: s.mrp,
              imageUrl: s.imageUrl,
            },
            'near_real',
            s.updatedAt,
          ),
        ),
        ...providerSeeds.filter((seed) => !snapshotMap.has(seed.sku)).map((s) =>
          buildOffer(params.provider, s, 'reference', null),
        ),
      ]
    : providerSeeds.map((s) => buildOffer(params.provider, s, 'reference', null));

  const categoryCounts: Record<string, number> = {};
  for (const offer of allOffers) {
    categoryCounts[offer.category] = (categoryCounts[offer.category] ?? 0) + 1;
  }

  const filtered = allOffers.filter((offer) => {
    if (catLower && catLower !== 'all' && offer.category.toLowerCase() !== catLower) {
      return false;
    }
    if (qLower) {
      const hay = `${offer.name} ${offer.brand} ${offer.category}`.toLowerCase();
      return hay.includes(qLower);
    }
    return true;
  });

  const isAllUnfiltered = (!catLower || catLower === 'all') && !qLower;
  const pagedOffers = isAllUnfiltered
    ? filtered.slice(page * ALL_VIEW_PAGE_SIZE, (page + 1) * ALL_VIEW_PAGE_SIZE)
    : filtered;
  const hasMore = isAllUnfiltered && (page + 1) * ALL_VIEW_PAGE_SIZE < filtered.length;

  const groups: ProductGroup[] = pagedOffers.map((offer) => ({
    canonicalGroupId: offer.canonicalGroupId,
    name: offer.name,
    brand: offer.brand,
    category: offer.category,
    packSize: offer.packSize,
    imageUrl: offer.imageUrl,
    offers: [offer],
    bestOffer: offer,
    unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
  }));

  return {
    groups,
    categories: [...providerCategories],
    categoryCounts,
    priceSource,
    page,
    hasMore,
  };
}

export function findGuestCatalogOffer(
  provider: ProviderId,
  snapshots: PublicPriceSnapshot[],
  externalSkuId: string,
): ProductOffer | null {
  const allowedCategorySet = new Set(getProviderCategories(provider).map((c) => c.toLowerCase()));
  const snap = snapshots.find(
    (s) => s.externalSkuId === externalSkuId && allowedCategorySet.has(s.category.toLowerCase()),
  );
  if (snap) {
    return buildOffer(
      provider,
      {
        sku: snap.externalSkuId,
        name: snap.name,
        brand: snap.brand,
        category: snap.category,
        packSize: snap.packSize,
        price: snap.price,
        mrp: snap.mrp,
        imageUrl: snap.imageUrl,
      },
      'near_real',
      snap.updatedAt,
    );
  }
  const seed = getSeedsForProvider(provider).find((s) => s.sku === externalSkuId);
  if (seed) {
    return buildOffer(provider, seed, 'reference', null);
  }
  return null;
}
