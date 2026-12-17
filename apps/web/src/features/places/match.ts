// Places › To place: where an unplaced thing probably belongs, from its name. "QGBT - Bloco E" -> the place "Bloco E";
// "Caixa Agua - H" -> the building coded H; "QGBT - Restaurante - Bloco N" -> the room "Restaurante - Bloco N" (the
// longest place name found wins). Whole words only ("Bloco W1" is not "Bloco W"); two equally good places = no guess.
export type MatchPlace = { id: string; name: string; code: string | null; kind: string | null };

const norm = (s: string) =>
  ` ${s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;

export function suggestPlace(thing: string, places: readonly MatchPlace[]): MatchPlace | null {
  const n = norm(thing);
  let best: { p: MatchPlace; score: number } | null = null;
  let tie = false;
  const consider = (p: MatchPlace, score: number) => {
    if (!best || score > best.score) {
      best = { p, score };
      tie = false;
    } else if (score === best.score && best.p.id !== p.id) tie = true;
  };
  for (const p of places) {
    const name = norm(p.name);
    if (name.trim().length >= 3 && n.includes(name)) consider(p, name.length);
    // a building's code at the end of the name: "Caixa Agua - H", "Reserva U"
    if (p.code && p.kind === "building" && new RegExp(` ${norm(p.code).trim()} $`).test(n)) consider(p, 2 + p.code.length);
  }
  return tie || !best ? null : (best as { p: MatchPlace }).p;
}
