/**
 * The feed of ready posts about new videos (docs/ANNOUNCE.md): one item is one sketch, newest first, only ready ones
 * (all networks merged or the waiting window passed). Fields: id (the poster's dedup key), title, cover, links per network —
 * addresses daetotyoma.com/<network>/<hash>, a pure function of the video id. Nothing about post styling here: the sender
 * knows how to style it. Served here through the admin function (password); the open copy of the same answer is /posts.json.
 * Rebuilt on every site build.
 */
export { GET } from "../posts.json";
