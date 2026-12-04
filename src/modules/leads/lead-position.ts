import { LexoRank } from "lexorank";

const legacyPosition = /^[0-9a-z]+1$/;
const lexorank = /^0\|[0-9a-z]{6}:(?:[0-9a-z]*[1-9a-z])?$/;

export const isLeadPosition = (position: string, id: string): boolean =>
  position.endsWith(`${id.toLowerCase()}1`) && (lexorank.test(position) || legacyPosition.test(position));

export function resolveLeadPosition(id: string, position: string | undefined, lastActivityAt: Date): string {
  if (position && lexorank.test(position)) return position;

  // Preserve the ordering of both saved legacy positions and older cards without a position.
  const activity = lastActivityAt?.getTime() || 0;
  const legacy = position && legacyPosition.test(position)
    ? position
    : `${(Number.MAX_SAFE_INTEGER - activity).toString(36).padStart(11, "0")}${id}1`;
  return `0|100000:${legacy}`;
}

export function positionAtStart(id: string, first?: string): string {
  const rank = first ? LexoRank.parse(first).genPrev() : LexoRank.middle();
  const position = rank.toString();
  // Add a unique suffix without crossing the first rank, even if it shares this prefix.
  const padding = first?.startsWith(position) ? "0".repeat(first.length - position.length) : "";
  return `${position}${padding}${id}1`;
}
