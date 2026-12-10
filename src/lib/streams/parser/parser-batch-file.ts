import type { Stream } from "../types";
import { parseEpisodeSpan } from "@/lib/episode-span";
import { isPlayableVideoPath } from "@/lib/media-file";

// Other add-ons label their lines with a picture ("📄 file.mkv"); their first line is
// often the show's name and not a torrent's.
const LABELLED_RX = /^\p{Extended_Pictographic}/u;
// "S03E05" and "3x05". Two digits at most before the "x", or "720x480" is an episode.
const EPISODE_CODE_RX = /(?:^|[^a-z0-9])(?:s(\d{1,3})[ ._-]*e(\d{1,4})|(\d{1,2})x(\d{1,3}))/gi;
// "- 52", "– 52", "_-_52_", "- 52v2". A year after the dash is not an episode.
const DASH_EPISODE_RX = /[\s_][-–][\s_](?!(?:19|20)\d\d)(\d{1,4})(?:v\d)?(?=$|[\s_[(.])/g;
// "E05", "Ep 5", "Ep. 5", "Ep_05", "Episode 5".
const WORD_EPISODE_RX = /(?:^|[^a-z0-9])(?:episode|ep|e)(?:\.\s?|[ _])?(\d{1,4})/gi;
// "[05]", "[05v2]": Chinese groups write the episode in brackets of its own.
const BRACKET_EPISODE_RX = /\[(?!(?:19|20)\d\d\])(\d{1,4})(?:v\d)?\]/g;
// "OVA", "OVA 2", "OVA - 04", "OAD". Not "OVAs", or an OVA added to a season ("+ OVA",
// "+[OVA ...]", "and OVA"), or the kind tag a tracker gives a torrent of every OVA ("[OVA] [2 из 2]").
const OVA_RX = /(?:^|[^a-z0-9])(?:ova|oad)(?:(?:\s[-–]\s|[ ._-])?(\d{1,2}))?(?![\da-z])/gi;
const ADDED_RX = /(?:[+&]|\band)[\s[(]*$/i;
const KIND_TAG_RX = /^\[(?:ova|oad)\]/i;
// "01 - 08": the number before a dash's episode starts a range, unless it is a season's or
// a part's ("Season 1 - 12", "Part 1 - 05").
const NUMBER_BEFORE_RX = /(?:^|[^a-z0-9])((?:season|part|vol|cour|book|movie)[\s_.]*)?(\d{1,4})$/i;
// What makes one episode the first of several: "E01-E12", "- 01 ~ 12", "E01+E02", "1 thru 13".
const RANGE_END_RX = /^(\s*(?:[-–~+]|to|thru|through)\s*)(ep?[ .]?\s*)?(\d{1,4})/i;
// After a dash, a bare end stands alone ("- 12 END"): not "- 24 Hours" or "- 3 Days Later".
const ALONE_AFTER_RX = /^\s*(?:$|[[\]()\d]|end\b)/i;
// "[Batch]", "Complete", "12 episodes".
const SEVERAL_RX = /\b(?:batch|complete|\d+\s+episodes)\b/i;
// Some sites cut a torrent's name at 64 characters, which can drop its episode.
const MAY_BE_CUT = 64;

function rangeFollows(rest: string, episode: number, afterCode = false): boolean {
  const m = RANGE_END_RX.exec(rest);
  if (!m || Number(m[3]) <= episode) return false;
  const after = rest.slice(m[0].length);
  // "- 1080p", "- 12th Doctor", "- 10bit".
  if (/^[a-z]/i.test(after)) return false;
  if (m[2] || !/[-–]/.test(m[1])) return true;
  // After "S02E05", " - 17" is the episode counted from the first season.
  if (afterCode) return false;
  return ALONE_AFTER_RX.test(after);
}

/** Reads the first episode a name gives by a dash, a word, brackets or as an OVA. */
function markerNamesOne(release: string): boolean {
  let first: { at: number; end: number; written: string; dash: boolean } | undefined;
  const take = (m: RegExpExecArray, written: string, dash = false) => {
    if (!first || m.index < first.at) {
      first = { at: m.index, end: m.index + m[0].length, written, dash };
    }
  };
  for (const m of release.matchAll(DASH_EPISODE_RX)) take(m, m[1], true);
  for (const m of release.matchAll(WORD_EPISODE_RX)) take(m, m[1]);
  for (const m of release.matchAll(BRACKET_EPISODE_RX)) take(m, m[1]);
  for (const m of release.matchAll(OVA_RX)) {
    if (ADDED_RX.test(release.slice(0, m.index + 1))) continue;
    if (!KIND_TAG_RX.test(release.slice(m.index))) take(m, m[1] ?? "0");
  }
  if (!first) return false;
  const episode = Number(first.written);
  const start = first.dash ? NUMBER_BEFORE_RX.exec(release.slice(0, first.at)) : null;
  // A range's first number is written like its last ("01 - 08"), or is 1 ("1 - 12"). Not a
  // sequel's or the show's own: "Bungou Stray Dogs 5 - 10", "Kaiju No 8 - 12", "Gundam 00 - 05".
  if (
    start &&
    !start[1] &&
    (start[2].length === first.written.length || start[2] === "1") &&
    Number(start[2]) > 0 &&
    Number(start[2]) < episode
  ) {
    return false;
  }
  return !rangeFollows(release.slice(first.end), episode);
}

function namesOneEpisode(release: string): boolean {
  const span = parseEpisodeSpan(release);
  if (span && span.episodeEnd > span.episode) return false;
  const codes = new Set<string>();
  for (const m of release.matchAll(EPISODE_CODE_RX)) {
    const episode = Number(m[2] ?? m[4]);
    if (rangeFollows(release.slice(m.index + m[0].length), episode, true)) return false;
    codes.add(`${Number(m[1] ?? m[3])}:${episode}`);
  }
  // One episode's code outweighs "Complete" or "Batch" in its title.
  if (codes.size > 0) return codes.size === 1;
  if (SEVERAL_RX.test(release)) return false;
  return markerNamesOne(release);
}

// Torrentio writes its lines with runs of commas and spaces made one space.
const oneSpace = (text: string) => text.replace(/[, ]+/g, " ");

/**
 * A file out of a torrent of several episodes: the add-on lists the torrent's name with the
 * file's under it, and the torrent's name gives no single episode. Unlike `seasonPack`, the
 * file is known, so nothing ranks by this.
 */
export function parseFromBatch(stream: Stream, seeders: number | null): boolean {
  // Only a torrent is a batch: one played from peers, or one listed with its seeders.
  if (!stream.infoHash && seeders == null) return false;
  const [release, line] = (stream.title?.trim() || stream.description?.trim() || "")
    .split("\n")
    // Also drops the "\r" of Windows line ends.
    .map((text) => text.trim())
    .filter(Boolean);
  if (!release || LABELLED_RX.test(release)) return false;
  // Torrentio leaves the file line out when the file is within 5% of the torrent's size, or
  // when the file's path holds the torrent's name. Only the second can hide more episodes. We
  // get the file's name without its folders, so a folder named like the torrent is missed.
  const hint = stream.behaviorHints?.filename;
  const picked =
    hint &&
    release.length < MAY_BE_CUT &&
    oneSpace(hint).includes(oneSpace(release)) &&
    namesOneEpisode(hint)
      ? hint
      : undefined;
  const file = line && isPlayableVideoPath(line) ? line : picked;
  if (!file || LABELLED_RX.test(file)) return false;
  return !namesOneEpisode(release);
}
