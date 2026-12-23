import { assembleStoryGuide } from "./assemble-step";
import { mergeNames } from "./merge-step";
import { locateName, nameKey, ownWords } from "./name-text";
import { checkNames, type RawNameEntry } from "./names-step";
import { applyReview, reviewGroups } from "./review-step";
import { syntheticText } from "./step-context.testing";
import { storyLexicon } from "./story-lexicon";
import {
  checkTies,
  narratorFill,
  tiesCast,
  type FilledNarrator,
} from "./ties-step";

const french = storyLexicon("fr");
const forms = ["NFC", "NFD"] as const;
const pairs = forms.flatMap((source) =>
  forms.map((model) => [source, model] as const),
);
const person = (
  name: string,
  what = "",
  aliases: string[] = [],
): RawNameEntry => ({ name, what, aliases, kind: "character" });

function book(
  chapters: string[],
  replies: RawNameEntry[][],
  narrator: (string | null)[] = [],
) {
  const text = syntheticText(chapters.map((chapter) => [chapter]));
  for (const [index, passage] of text.passages.entries()) {
    passage.start = 0;
    passage.end = passage.text.length;
    const chapter = text.chapters[index];
    chapter.start = 0;
    chapter.end = passage.end;
    chapter.parts[0].end = passage.end;
    chapter.lines = [{ at: 0, text: passage.text }];
  }
  const names = new Map(
    text.passages.map((passage, index) => [
      passage.id,
      checkNames(
        { entries: replies[index], narrator: narrator[index] ?? null },
        passage,
        { title: "Fixture", authors: [] },
        french,
      ),
    ]),
  );
  const merge = mergeNames(text.passages, names, french);
  const review = (groups: unknown[] = []) =>
    applyReview(reviewGroups(groups, merge, text), merge, text, french);
  const raw = new Map(
    text.passages.map((passage) => [passage.s, passage.text]),
  );
  const payload = (groups: unknown[] = []) =>
    assembleStoryGuide({
      textKey: text.key,
      pipeline: "fixture",
      builtAt: "2026-01-01T00:00:00Z",
      language: "fr",
      models: {},
      coverage: 1,
      sections: [],
      text,
      raw,
      merge,
      review: review(groups),
      ties: [],
      lines: [],
      profiles: [
        {
          through: { chapter: 1, part: null },
          dropped: [],
          rewritten: 0,
          profiles: [{ entity: 0, text: "Elle arrive." }],
        },
        {
          through: { chapter: 2, part: null },
          dropped: [],
          rewritten: 0,
          profiles: [{ entity: 0, text: "Elle garde la clef." }],
        },
      ],
      summaries: [],
    }).payload;
  return { text, names, merge, review, raw, payload };
}

function relationship(
  fixture: ReturnType<typeof book>,
  a: string,
  b: string,
  quote: string,
  type = "sibling_of",
  fill?: FilledNarrator,
) {
  const passage = fixture.text.passages.at(-1)!;
  const cast = tiesCast(
    fixture.names.get(passage.id)!,
    passage.text,
    fill,
    french,
  );
  return checkTies(
    [{ a, b, quote, type }],
    passage,
    cast,
    fixture.merge.placement[passage.id],
  );
}

describe("French canonical observations", () => {
  it.each(
    pairs.flatMap(([source, nextSource]) =>
      pairs.map(
        ([model, nextModel]) => [source, nextSource, model, nextModel] as const,
      ),
    ),
  )(
    "keeps one equivalent observation and the original source anchor (%s %s / %s %s)",
    (source, nextSource, model, nextModel) => {
      const first = "Élodie".normalize(source);
      const next = "Élodie".normalize(nextSource);
      const name = "Élodie".normalize(model);
      const repeated = "Élodie".normalize(nextModel);
      const fixture = book(
        [
          `😀 ${first} salue ${next}. On l’appelle La Factrice.`,
          `${next} revient avec la clef. Elodie attend.`,
        ],
        [
          [
            person(name, "Factrice", ["La Factrice"]),
            person(repeated, "Factrice", ["La Factrice"]),
          ],
          [person(repeated, "Garde la clef"), person("Elodie", "Attend")],
        ],
      );
      expect(fixture.names.get("c1p1")!.entries).toHaveLength(1);
      expect(fixture.merge.entities).toHaveLength(2);
      expect(fixture.merge.entities[0].what.map(({ text }) => text)).toEqual([
        "Factrice",
        "Garde la clef",
      ]);
      expect(fixture.merge.placement.c1p1[nameKey(name)]).toBe(0);
      expect(fixture.merge.placement.c2p1[nameKey(repeated)]).toBe(0);
      const [entity] = fixture.payload().entities;
      expect(entity.name).toBe(name);
      expect(entity.names).toMatchObject([
        { text: name, at: { s: 0, o: 3, q: first } },
        { text: "La Factrice" },
      ]);
      expect(entity.names).toHaveLength(2);
      expect(entity.profiles.map(({ text }) => text)).toEqual([
        "Elle arrive.",
        "Elle garde la clef.",
      ]);
      const differing = book(
        [`${first} livre le courrier à ${next}.`],
        [[person(name, "Factrice"), person(repeated, "Voisine")]],
      );
      expect(
        differing.names.get("c1p1")!.entries.map(({ what }) => what),
      ).toEqual(["Factrice", "Voisine"]);
    },
  );

  it("retains different descriptions, kinds and useful aliases even for identical display names", () => {
    const fixture = book(
      ["Élodie dite La Factrice parle à Élodie dite La Voisine."],
      [
        [
          person("Élodie", "Distribue le courrier", ["La Factrice"]),
          person("Élodie", "Distribue le courrier", ["La Voisine"]),
          person("E\u0301lodie", "Habite à côté"),
          { ...person("Élodie", "Habite à côté"), kind: "place" },
        ],
      ],
    );
    const entries = fixture.names.get("c1p1")!.entries;
    expect(
      entries.map(({ what, kind, aliases }) => [what, kind, aliases]),
    ).toEqual([
      ["Distribue le courrier", "character", ["La Factrice"]],
      ["Distribue le courrier", "character", ["La Voisine"]],
      ["Habite à côté", "character", []],
      ["Habite à côté", "place", []],
    ]);
    expect(fixture.merge.entities[0].names.map(({ text }) => text)).toEqual([
      "Élodie",
      "La Factrice",
      "La Voisine",
    ]);
  });

  it("retains separately identified characters sharing a visible first name", () => {
    const fixture = book(
      ["Élodie Caron parle à Élodie Borel."],
      [[person("Élodie Caron"), person("Élodie Borel")]],
    );
    expect(
      fixture.payload([{ ids: [0, 1] }]).entities.map(({ name }) => name),
    ).toEqual(["Élodie Caron", "Élodie Borel"]);
  });
});

describe("French relationship evidence and ownership", () => {
  it.each(
    pairs.flatMap(([source, model]) =>
      (["'", "’"] as const).map(
        (apostrophe) => [source, model, apostrophe] as const,
      ),
    ),
  )(
    "adds unambiguous elided evidence and keeps exact spans (%s %s %s)",
    (source, model, apostrophe) => {
      for (const [first, kin, second, prefix] of [
        ["Zoé", "la sœur", "Élodie", "d"],
        ["Joël", "le frère", "Anaïs", "D"],
      ] as const) {
        const quote =
          `${first} est ${kin} ${prefix}${apostrophe}${second}`.normalize(
            source,
          );
        const fixture = book(
          [`😀 ${quote}.`],
          [[person(first.normalize(model)), person(second.normalize(model))]],
        );
        expect(
          relationship(
            fixture,
            first.normalize(source),
            second.normalize(source),
            quote,
          ).kept,
        ).toMatchObject([
          {
            aEntity: 0,
            bEntity: 1,
            evidence: "quote",
            quote: { offset: 3, text: quote },
          },
        ]);
      }
    },
  );

  it.each([
    ["D’Artagnan", "Artagnan"],
    ["Jean d'Ormesson", "Ormesson"],
    ["O'Connor", "Connor"],
  ])(
    "gives precedence to %s over another character named %s",
    (name, distractor) => {
      const quote = `Joël est le frère de ${name}`;
      const source = `${distractor} et Zoé attendent.\n\n${"Une longue pause. ".repeat(130)}\n\n${quote}.`;
      const fixture = book(
        [source],
        [[person("Joël"), person(name), person(distractor), person("Zoé")]],
      );
      expect(relationship(fixture, "Joël", name, quote).kept).toMatchObject([
        { bEntity: 1, evidence: "quote" },
      ]);
      for (const other of [distractor, "Zoé"]) {
        const result = relationship(fixture, "Joël", other, quote);
        expect(result.kept).toEqual([]);
        expect(result.dropped[0].reason).toBe(
          "a side is not named near the quote",
        );
      }
    },
  );

  it("does not use an elided suffix claimed by two cast entities", () => {
    const quote = "Joël est le frère d’Évrard";
    const source = `Léon Évrard et Paul Évrard attendent.\n\n${"Une longue pause. ".repeat(130)}\n\n${quote}.`;
    const fixture = book(
      [source],
      [[person("Joël"), person("Léon Évrard"), person("Paul Évrard")]],
    );
    for (const name of ["Léon Évrard", "Paul Évrard"]) {
      expect(relationship(fixture, "Joël", name, quote).dropped[0].reason).toBe(
        "a side is not named near the quote",
      );
    }
  });

  it("does not give unrelated nearby names direct quotation evidence", () => {
    const quote = "Joël est le frère de D’Artagnan";
    const fixture = book(
      [`Artagnan et Zoé attendent.\n\nIl sourit.\n\n${quote}.`],
      [
        [
          person("Joël"),
          person("D’Artagnan"),
          person("Artagnan"),
          person("Zoé"),
        ],
      ],
    );
    expect(
      relationship(fixture, "Joël", "D’Artagnan", quote).kept,
    ).toMatchObject([{ bEntity: 1, evidence: "quote" }]);
    for (const name of ["Artagnan", "Zoé"]) {
      expect(
        relationship(fixture, "Joël", name, quote).kept.some(
          ({ evidence }) => evidence === "quote",
        ),
      ).toBe(false);
    }
  });

  it.each(pairs)(
    "masks family titles without touching the actual quote (%s %s)",
    (source, model) => {
      for (const explicit of [false, true]) {
        const quote =
          `Joël sourit à Tante Irène${explicit ? ", sa tante" : ""}`.normalize(
            source,
          );
        const aunt = "Tante Irène".normalize(model);
        const fixture = book(
          [`😀 ${quote}.`],
          [[person("Joël".normalize(model)), person(aunt)]],
        );
        const ties = relationship(
          fixture,
          aunt,
          "Joël",
          quote,
          "aunt_or_uncle_of",
        );
        if (explicit)
          expect(ties.kept).toMatchObject([
            { aEntity: 1, bEntity: 0, quote: { offset: 3, text: quote } },
          ]);
        else expect(ties.dropped[0].reason).toBe("family only by a title");
      }
    },
  );

  it.each(pairs)(
    "resolves filled narrator and ordinary endpoints to their own placements (%s %s)",
    (source, model) => {
      const quote = "Zoé est ma sœur".normalize(source);
      const narrator = "Élodie".normalize(model);
      const fixture = book(
        [
          "Élodie arrive. Je suis ici. Je suis prête et je reste.".normalize(
            source,
          ),
          `Je vous dis ce que je sais et je reste : ${quote}.`,
        ],
        [[person(narrator)], [person("Zoé".normalize(model))]],
        [narrator],
      );
      const fill = narratorFill(
        fixture.text.passages,
        fixture.names,
        fixture.merge,
        fixture.review(),
        french,
      ).get("c2p1");
      expect(fill).toMatchObject({ name: narrator, entity: 0 });
      expect(
        relationship(
          fixture,
          "Élodie".normalize(source),
          "Zoé".normalize(source),
          quote,
          "sibling_of",
          fill,
        ).kept,
      ).toMatchObject([
        { a: narrator, aEntity: 0, bEntity: 1, quote: { text: quote } },
      ]);
      const conflict = {
        name: "Zoé".normalize(model),
        names: ["Zoé".normalize(model)],
        entity: 7,
      };
      const competing = book(
        [`${quote}. Joël ouvre la porte.`],
        [[person("Zoé".normalize(model)), person("Joël")]],
      );
      expect(
        relationship(
          competing,
          "Zoé".normalize(source),
          "Joël",
          quote,
          "sibling_of",
          conflict,
        ).dropped[0].reason,
      ).toBe("name not in the cast");
    },
  );

  it("rejects crossed and exact forms of a shared alias but accepts equivalent aliases of one placed entity", () => {
    const quote = "Élodie est la sœur de Zoé";
    const fixture = book(
      [`${quote}. Jeanne attend. Anaïs arrive.`],
      [[person("Jeanne"), person("Anaïs"), person("Zoé")]],
    );
    const passage = fixture.text.passages[0];
    const names = fixture.names.get(passage.id)!;
    names.entries[0].aliases = ["Élodie", "E\u0301lodie"];
    for (const form of forms) {
      expect(
        relationship(fixture, "Élodie".normalize(form), "Zoé", quote).kept,
      ).toMatchObject([{ aEntity: 0, bEntity: 2 }]);
    }
    names.entries[1].aliases = ["E\u0301lodie"];
    for (const form of forms) {
      expect(
        relationship(fixture, "Élodie".normalize(form), "Zoé", quote).dropped[0]
          .reason,
      ).toBe("name not in the cast");
    }
  });
});

describe("French title filtering and bounded literal patterns", () => {
  it.each(pairs)(
    "filters Maître before resolving a titled alias in Names, Merge and Review (%s %s)",
    (titleForm, surnameForm) => {
      const title = `${"Maître".normalize(titleForm)} ${"Évrard".normalize(surnameForm)}`;
      const leon = "Léon Évrard";
      expect(ownWords(title, french)).toEqual(["évrard"]);
      const aliased = book(
        [`${title} arrive.`, `${leon} signe : ${title}.`],
        [[person(title)], [person(leon, "", [title])]],
      );
      expect(aliased.names.get("c2p1")!.entries[0].aliases).toEqual([title]);
      expect(aliased.merge.entities).toHaveLength(1);
      const separate = book(
        [`${title} arrive.`, `${leon} signe.`, "Paul Évrard parle."],
        [[person(title)], [person(leon)], [person("Paul Évrard")]],
      );
      expect(
        separate.review([{ ids: [0, 1] }]).cast.map(({ members }) => members),
      ).toContainEqual([0, 1]);
      expect(separate.review([{ ids: [1, 2] }]).cast).toHaveLength(3);
    },
  );

  it.each([
    "Élodie",
    "E\u0301lodie",
    "김",
    "Lư\u0303",
    "É\u0327",
    "E\u0301lodie d’Ormé",
  ])("recognizes the exact literal %s after an astral character", (name) => {
    const text = `😀 ${name} arrive.`;
    expect(locateName(text, name, null, true)).toEqual({
      offset: 3,
      text: name,
    });
    expect(locateName(`😀 x${name}x arrive.`, name, null, true)).toBeNull();
    expect(
      book([text], [[person(name)]]).names.get("c1p1")!.entries[0].at[name]
        .text,
    ).toBe(name);
  });
});

describe("French Review canonically equivalent revelations", () => {
  it.each(pairs)(
    "recovers the explicit chapter-3 Épervier reveal with its original anchor (%s %s)",
    (source, model) => {
      const quote = "Élodie est surnommée Épervier".normalize(source);
      const fixture = book(
        [
          "Élodie arrive.",
          "Épervier attend.",
          `😀 ${quote}.`,
          "Épervier repart.",
        ],
        [
          [person("Élodie".normalize(model))],
          [person("Épervier".normalize(model))],
          [],
          [person("Épervier".normalize(model))],
        ],
      );
      const group = [{ ids: [0, 1], from: 3 }];
      const review = fixture.review(group);
      expect(review.joins).toMatchObject([
        { chapter: 3, at: { passage: "c3p1", offset: 3, text: quote } },
      ]);
      const anchor = fixture.payload(group).entities[0].joins[0].at;
      expect(anchor).toMatchObject({ s: 2, o: 3, q: quote });
      expect([1, 2, 3].map((section) => anchor.s <= section)).toEqual([
        false,
        true,
        true,
      ]);
    },
  );

  it.each(pairs)(
    "recognizes an implicit alias cue at the first chapter that names it (%s %s)",
    (source, model) => {
      const quote = "Épervier est le surnom, alias Élodie".normalize(source);
      const fixture = book(
        ["Élodie arrive.", `😀 ${quote}.`],
        [
          [person("Élodie".normalize(model))],
          [person("Épervier".normalize(model))],
        ],
      );
      expect(fixture.review([{ ids: [0, 1] }]).joins).toMatchObject([
        { chapter: 2, at: { passage: "c2p1", offset: 3 } },
      ]);
    },
  );

  it("does not count the same occurrence twice for an ambiguous alias", () => {
    const fixture = book(
      [
        "Élodie Caron arrive.",
        "Élodie descend.",
        "😀 E\u0301lodie Caron attend.",
      ],
      [[person("Élodie Caron")], [person("Élodie")], []],
    );
    expect(fixture.review([{ ids: [0, 1], from: 3 }]).joins).toEqual([]);
  });

  it("rejects an implicit join without a cue and a timed join without whole-name corroboration", () => {
    const fixture = book(
      ["Élodie arrive.", "Épervier attend.", "😀 Élodie croise Éperviers."],
      [[person("E\u0301lodie")], [person("E\u0301pervier")], []],
    );
    expect(fixture.review([{ ids: [0, 1] }]).joins).toEqual([]);
    expect(fixture.review([{ ids: [0, 1], from: 3 }]).joins).toEqual([]);
  });
});

describe("French family direction", () => {
  it.each(pairs)(
    "corrects one-sided elder titles and swaps both owners (%s stored, %s response)",
    (stored, response) => {
      for (const [title, type, raw] of [
        [
          "Grand-mère Irène",
          "grandparent_of",
          "Joël est le petit-fils de Grand-mère Irène",
        ],
        [
          "Grand-père Rémi",
          "grandparent_of",
          "Joël est le petit-fils de Grand-père Rémi",
        ],
        [
          "Tante Irène",
          "aunt_or_uncle_of",
          "Joël rend visite à Tante Irène, sa tante",
        ],
        [
          "Oncle Rémi",
          "aunt_or_uncle_of",
          "Joël rend visite à Oncle Rémi, son oncle",
        ],
      ]) {
        const quote = raw.normalize(stored);
        const elder = title.normalize(stored);
        const child = "Joël".normalize(stored);
        const fixture = book(
          [`😀 ${quote}.`],
          [[person(child), person(elder)]],
        );
        const outcomes = [
          relationship(
            fixture,
            child.normalize(response),
            elder.normalize(response),
            quote,
            type,
          ),
          relationship(
            fixture,
            elder.normalize(response),
            child.normalize(response),
            quote,
            type,
          ),
        ];
        for (const result of outcomes) {
          expect(result.dropped).toEqual([]);
          expect(result.kept).toMatchObject([
            {
              a: elder,
              b: child,
              aEntity: 1,
              bEntity: 0,
              type,
              evidence: "quote",
              quote: { passage: "c1p1", text: quote, offset: 3 },
            },
          ]);
        }
      }
    },
  );

  it.each([
    ["Rémi", "Irène", "Irène est la grand-mère de Rémi"],
    [
      "Grand-père Rémi",
      "Grand-mère Irène",
      "Grand-mère Irène est la grand-mère de Grand-père Rémi",
    ],
  ])(
    "leaves the proposed order when there is no unique elder title (%s, %s)",
    (first, second, quote) => {
      const fixture = book(
        [quote],
        [[person(first.normalize("NFD")), person(second.normalize("NFD"))]],
      );
      expect(
        relationship(fixture, first, second, quote, "grandparent_of").kept,
      ).toMatchObject([
        {
          a: first.normalize("NFD"),
          b: second.normalize("NFD"),
          aEntity: 0,
          bEntity: 1,
          quote: { text: quote, offset: 0 },
        },
      ]);
    },
  );
});
