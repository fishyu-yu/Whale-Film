// Publicly hosted, openly licensed test media used by DemoProvider.
// Licences were read from Wikimedia Commons file metadata (2026-10-16).
// The video bytes are streamed directly from the original hosts; CineFlow
// never stores them.

export type DemoFile = {
  path: string;
  url: string;
  mimeType: string;
  size?: number;
  license: string;
  attribution: string;
  sourcePage: string;
};

const WM = "https://upload.wikimedia.org/wikipedia/commons/transcoded";

export const DEMO_FILES: DemoFile[] = [
  {
    path: "Movies/Big Buck Bunny (2008)/Big.Buck.Bunny.2008.480p.webm",
    url: `${WM}/c/c0/Big_Buck_Bunny_4K.webm/Big_Buck_Bunny_4K.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 3.0",
    attribution: "Blender Foundation | peach.blender.org",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm",
  },
  {
    path: "Movies/Big Buck Bunny (2008)/Big.Buck.Bunny.2008.HLS.m3u8",
    url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    mimeType: "application/vnd.apple.mpegurl",
    license: "CC BY 3.0",
    attribution: "Blender Foundation; HLS test stream hosted by Mux (test-streams.mux.dev)",
    sourcePage: "https://test-streams.mux.dev/",
  },
  {
    path: "Movies/Sintel (2010)/Sintel.2010.480p.webm",
    url: `${WM}/f/f1/Sintel_movie_4K.webm/Sintel_movie_4K.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 3.0",
    attribution: "Blender Foundation | durian.blender.org",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Sintel_movie_4K.webm",
  },
  {
    path: "Movies/Tears of Steel (2012)/Tears.of.Steel.2012.480p.webm",
    url: `${WM}/1/10/Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm/Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 3.0",
    attribution: "Blender Foundation | mango.blender.org",
    sourcePage:
      "https://commons.wikimedia.org/wiki/File:Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm",
  },
  {
    path: "Movies/Elephants Dream (2006)/Elephants.Dream.2006.480p.webm",
    url: `${WM}/a/a2/Elephants_Dream_%282006%29.webm/Elephants_Dream_%282006%29.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 2.5",
    attribution: "Orange Open Movie Team / Blender Foundation",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Elephants_Dream_(2006).webm",
  },
  {
    path: "Movies/Spring (2019)/Spring.2019.480p.webm",
    url: `${WM}/a/a5/Spring_-_Blender_Open_Movie.webm/Spring_-_Blender_Open_Movie.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 4.0",
    attribution: "Andy Goralczyk / Blender Foundation",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Spring_-_Blender_Open_Movie.webm",
  },
  {
    path: "Movies/Cosmos Laundromat (2015)/Cosmos.Laundromat.2015.480p.webm",
    url: `${WM}/3/36/Cosmos_Laundromat_-_First_Cycle_-_Official_Blender_Foundation_release.webm/Cosmos_Laundromat_-_First_Cycle_-_Official_Blender_Foundation_release.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY-SA 3.0",
    attribution: "Blender Foundation | gooseberry.blender.org",
    sourcePage:
      "https://commons.wikimedia.org/wiki/File:Cosmos_Laundromat_-_First_Cycle_-_Official_Blender_Foundation_release.webm",
  },
  {
    path: "Shows/Caminandes/Season 01/Caminandes.S01E01.Llama.Drama.480p.webm",
    url: `${WM}/d/d0/Caminandes-_Llama_Drama_-_Short_Movie.ogv/Caminandes-_Llama_Drama_-_Short_Movie.ogv.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 3.0",
    attribution: "Pablo Vazquez, Beorn Leonard, Francesco Siddi / Blender Foundation",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Caminandes-_Llama_Drama_-_Short_Movie.ogv",
  },
  {
    path: "Shows/Caminandes/Season 01/Caminandes.S01E02.Gran.Dillama.480p.webm",
    url: `${WM}/7/7c/Caminandes_-_Gran_Dillama_-_Blender_Foundation%27s_new_Open_Movie.webm/Caminandes_-_Gran_Dillama_-_Blender_Foundation%27s_new_Open_Movie.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY-SA 3.0",
    attribution: "Pablo Vazquez, Beorn Leonard, Francesco Siddi / Blender Foundation",
    sourcePage:
      "https://commons.wikimedia.org/wiki/File:Caminandes_-_Gran_Dillama_-_Blender_Foundation%27s_new_Open_Movie.webm",
  },
  {
    path: "Shows/Caminandes/Season 01/Caminandes.S01E03.Llamigos.480p.webm",
    url: `${WM}/a/ab/Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm/Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "CC BY 3.0",
    attribution: "Blender Foundation",
    sourcePage: "https://commons.wikimedia.org/wiki/File:Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm",
  },
  {
    // HLS test stream with CORS headers (required by hls.js in non-Safari browsers).
    path: "Test/Mux.HLS.Test.Stream.m3u8",
    url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    mimeType: "application/vnd.apple.mpegurl",
    license: "CC BY 3.0",
    attribution: "Big Buck Bunny, Blender Foundation; HLS test stream hosted by Mux (test-streams.mux.dev)",
    sourcePage: "https://test-streams.mux.dev/",
  },
  {
    // Deliberately broken: exercises the player's error handling.
    path: "Test/Broken.Stream.Playback.Failure.Test.webm",
    url: `${WM}/0/00/CineFlow_does_not_exist.webm/CineFlow_does_not_exist.webm.480p.vp9.webm`,
    mimeType: "video/webm",
    license: "n/a",
    attribution: "Playback failure test (intentionally returns 404)",
    sourcePage: "https://commons.wikimedia.org/",
  },
];
