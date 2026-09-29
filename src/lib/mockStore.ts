import type { Multilingual } from "./multilingual";

export interface StoreProduct {
  id: string;
  image: string;
  badge?: Multilingual;
  title: Multilingual;
  description: Multilingual;
  priceUsd: number;
  oldPriceUsd?: number;
}

const img = (seed: string) =>
  `https://images.unsplash.com/photo-${seed}?auto=format&fit=crop&w=900&q=70`;

export const storeProducts: StoreProduct[] = [
  {
    id: "starter-3",
    image: img("1512820790803-83ca734da794"),
    badge: { en: "Starter" },
    title: {
      en: "Starter Bundle — 3 Printed Stories",
    },
    description: {
      en: "Three of our most-loved bedtime stories, beautifully printed on premium paper. Perfect first gift.",
    },
    priceUsd: 19,
  },
  {
    id: "family-5",
    image: img("1481627834876-b7833e8f5570"),
    badge: { en: "Most popular ⭐" },
    title: {
      en: "Family Bundle — 5 Printed Stories",
    },
    description: {
      en: "Five hand-picked adventures with hardcover binding and a custom name page for your child.",
    },
    priceUsd: 29,
    oldPriceUsd: 39,
  },
  {
    id: "ultimate-50",
    image: img("1507842217343-583bb7270b66"),
    badge: { en: "Best value" },
    title: {
      en: "Ultimate Bundle — Up to 50 Pages",
    },
    description: {
      en: "Build your own up-to-50-page hardcover book from any stories in our library. Fully personalized.",
    },
    priceUsd: 49,
  },
  {
    id: "ai-printed",
    image: img("1488646953014-85cb44e25828"),
    badge: { en: "New ✨" },
    title: {
      en: "Print Your AI Story",
    },
    description: {
      en: "Turn any AI-generated story into a printed keepsake with custom illustrations.",
    },
    priceUsd: 25,
  },
];
