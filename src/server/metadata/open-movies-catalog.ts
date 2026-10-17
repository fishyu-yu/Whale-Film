// Catalog metadata for the demo media, used by the seed script and served by
// the "open-movies" metadata provider. Descriptions are written for CineFlow;
// licence and attribution come from the Wikimedia Commons file pages listed
// in src/server/providers/demo-files.ts. No third-party artwork is used.

export type DemoTitle = {
  name: string;
  originalName?: string;
  type: "MOVIE" | "SERIES";
  isAnime: boolean;
  year: number;
  runtimeMin?: number;
  genres: string[];
  overview: string;
  credit: string;
  director?: string;
  countries?: string[];
  language?: string;
  episodes?: { season: number; number: number; name: string; overview?: string }[];
};

const BF = "Blender Foundation";

export const DEMO_TITLES: DemoTitle[] = [
  {
    name: "大雄兔",
    originalName: "Big Buck Bunny",
    type: "MOVIE",
    isAnime: true,
    year: 2008,
    runtimeMin: 10,
    genres: ["动画", "喜剧"],
    overview: "一只温和的大兔子被三只调皮的啮齿动物接连捉弄，终于决定用自己的方式回敬它们。",
    credit: `© 2008 ${BF} | peach.blender.org · CC BY 3.0`,
  },
  {
    name: "辛特尔",
    originalName: "Sintel",
    type: "MOVIE",
    isAnime: true,
    year: 2010,
    runtimeMin: 15,
    genres: ["动画", "奇幻"],
    overview: "少女辛特尔踏上漫长旅途，寻找被掳走的幼龙伙伴，却在终点面对意想不到的真相。",
    credit: `© 2010 ${BF} | durian.blender.org · CC BY 3.0`,
  },
  {
    name: "钢铁之泪",
    originalName: "Tears of Steel",
    type: "MOVIE",
    isAnime: false,
    year: 2012,
    runtimeMin: 12,
    genres: ["科幻", "动作"],
    overview: "在未来的阿姆斯特丹，一群科学家试图通过一次重返过去的计划，阻止机器人毁灭世界。",
    credit: `© 2012 ${BF} | mango.blender.org · CC BY 3.0`,
  },
  {
    name: "大象之梦",
    originalName: "Elephants Dream",
    type: "MOVIE",
    isAnime: true,
    year: 2006,
    runtimeMin: 11,
    genres: ["动画", "科幻"],
    overview: "两个人在一座庞大而怪异的机器世界中穿行，对眼前所见却有着截然不同的理解。",
    credit: "© 2006 Orange Open Movie Team / Blender Foundation · CC BY 2.5",
  },
  {
    name: "春",
    originalName: "Spring",
    type: "MOVIE",
    isAnime: true,
    year: 2019,
    runtimeMin: 8,
    genres: ["动画", "奇幻"],
    overview: "牧羊女与她的狗面对远古的精灵，在生与死的循环中寻找继续前行的勇气。",
    credit: `© 2019 Andy Goralczyk / ${BF} · CC BY 4.0`,
  },
  {
    name: "宇宙洗衣房",
    originalName: "Cosmos Laundromat",
    type: "MOVIE",
    isAnime: true,
    year: 2015,
    runtimeMin: 12,
    genres: ["动画", "喜剧"],
    overview: "一只厌倦生活的绵羊在荒岛上遇见神秘的推销员，获得了体验无数种人生的机会。",
    credit: `© 2015 ${BF} | gooseberry.blender.org · CC BY-SA 3.0`,
  },
  {
    name: "Caminandes",
    type: "SERIES",
    isAnime: true,
    year: 2013,
    genres: ["动画", "喜剧"],
    overview: "巴塔哥尼亚的小羊驼 Koro 总想越过栅栏、吃到对面的东西，每一次都闹出新的笑话。",
    credit: `© ${BF} · 第 1、3 集 CC BY 3.0，第 2 集 CC BY-SA 3.0`,
    episodes: [
      { season: 1, number: 1, name: "Llama Drama", overview: "Koro 想穿过一条公路。" },
      { season: 1, number: 2, name: "Gran Dillama", overview: "围栏另一边的草看起来总是更绿。" },
      { season: 1, number: 3, name: "Llamigos", overview: "Koro 遇到了一只同样饥饿的企鹅。" },
    ],
  },
];

// Facts for the 映集 detail page and filters (Blender Studio is in Amsterdam).
export const DEMO_FACTS: Record<string, { director: string; countries: string[]; language: string }> = {
  "Big Buck Bunny": { director: "Sacha Goedegebure", countries: ["荷兰"], language: "无对白" },
  Sintel: { director: "Colin Levy", countries: ["荷兰"], language: "英语" },
  "Tears of Steel": { director: "Ian Hubert", countries: ["荷兰"], language: "英语" },
  "Elephants Dream": { director: "Bassam Kurdali", countries: ["荷兰"], language: "英语" },
  Spring: { director: "Andy Goralczyk", countries: ["荷兰"], language: "无对白" },
  "Cosmos Laundromat": { director: "Mathieu Auvray", countries: ["荷兰"], language: "英语" },
  Caminandes: { director: "Pablo Vazquez", countries: ["荷兰"], language: "无对白" },
};
