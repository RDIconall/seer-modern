import type {
  ConversationRow,
  DeleteRow,
  InboxView,
  MatterCard,
} from "@/lib/v2/view/types";

/**
 * A representative view at realistic density: work for one counterparty
 * spread across several parts of the business, a long tail of disposable
 * mail, and a handful the safety layer refused to delete. Every company,
 * person, code, and address here is invented; this file is committed source.
 * Keep it that way — never paste real mail into it.
 */

const functions = [
  "board",
  "sales — leads",
  "sales — new requests",
  "sales — contracting",
  "marketing",
  "operations — studies",
  "quality",
  "systems (it)",
  "recruiting",
  "hr",
  "finance (ar/ap)",
  "Newsletters & vendor mail",
  "IT & software notices",
];

/** Filler so the board is seen at something like real density. */
const filler = (section: string, titles: string[]): MatterCard[] =>
  titles.map((title) =>
    matter(title, section, section.includes("—") ? "northwind" : "internal", [
      row(title, "Morgan Ellis", "One thread.", section, "Internal", 12),
    ]),
  );

let n = 0;
const row = (
  subject: string,
  from: string,
  summary: string,
  category: string,
  counterparty: string,
  hoursAgo = 5,
  weSpokeLast = false,
): ConversationRow => ({
  conversationId: `c${n++}`,
  providerConversationId: `p${n}`,
  subject,
  from,
  at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(),
  weSpokeLast,
  summary,
  owner: "you",
  priority: 2,
  dueDate: null,
  category,
  counterparty,
  nativeUrl: "https://outlook.office.com/mail/",
});

const deletable = (r: ConversationRow): DeleteRow => ({
  ...r,
  deleteToken: `tok-${r.conversationId}`,
  vetoReasons: [],
});

const matter = (
  title: string,
  section: string,
  orgUnit: string,
  conversations: ConversationRow[],
  yieldLine?: string,
): MatterCard => ({
  matterId: `m${n++}`,
  title,
  shortTitle: (title
    .replace(/\bRDI\b/gi, "")
    .replace(/\b(and|the|for|with)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 5)
    .join(" "))
    .trim(),
  status: "open",
  orgUnit,
  section,
  summary: conversations[0]?.summary ?? "",
  nextAction: conversations[0]?.summary ?? "",
  owner: conversations[0]?.owner ?? "nobody",
  dueDate: conversations[0]?.dueDate ?? null,
  conversations,
  yields: yieldLine
    ? [
        {
          conversationId: conversations[0]?.conversationId ?? "",
          kind: "matter_connection",
          headline: yieldLine,
          detail: null,
          matterTitle: title,
        },
      ]
    : [],
});

const atlas: MatterCard[] = [
  matter(
    "Northwind RD001234 stability extension",
    "operations — studies",
    "northwind",
    [
      row(
        "RE: RMS Amendment #01 to SOW #003",
        "Dana Whitfield",
        "Amendment needs countersignature before the extension starts.",
        "operations — studies",
        "Northwind",
        3,
      ),
      row(
        "Stability pull schedule Q3",
        "Casey Noor",
        "Pull points confirmed for August and September.",
        "operations — studies",
        "Northwind",
        26,
      ),
    ],
    "Amendment awaiting your countersignature",
  ),
  matter(
    "Northwind RCD_1003 Anti-TPO sample collection",
    "operations — studies",
    "northwind",
    [
      row(
        "Project Update: RCD_1003 Anti-TPO",
        "Dana Whitfield",
        "CRF and database due before 14 August.",
        "operations — studies",
        "Northwind",
        8,
      ),
    ],
    "Deliverables due 14 August",
  ),
  matter(
    "Northwind IgG plasma sourcing event",
    "sales — new requests",
    "northwind",
    [
      row(
        "ACTION: Invitation to participate in event TZC9001",
        "Northwind myBuy",
        "Bid response due through the sourcing portal by 31 August.",
        "sales — new requests",
        "Northwind",
        12,
      ),
      row(
        "Response time revised for event Vitamin D2",
        "Northwind myBuy",
        "Deadline moved to 30 August.",
        "sales — new requests",
        "Northwind",
        30,
      ),
    ],
    "Bid due 31 August",
  ),
  matter(
    "Northwind RDI phase 2 pricing",
    "sales — contracting",
    "northwind",
    [
      row(
        "Phase 2 pricing schedule",
        "Jordan Pike",
        "Pricing schedule returned with two open line items.",
        "sales — contracting",
        "Northwind",
        50,
      ),
    ],
  ),
  matter(
    "Northwind Diagnostics PO acknowledgement PO-1001",
    "finance (ar/ap)",
    "northwind",
    [
      row(
        "PO acknowledgement PO-1001",
        "Northwind Vendor Portal",
        "Purchase order acknowledged; invoice on 30-day terms.",
        "finance (ar/ap)",
        "Northwind",
        70,
      ),
    ],
  ),
  matter(
    "Ridgeline IRB ICF review — RCD_1002 Hana Cho study",
    "quality",
    "ridgeline",
    [
      row(
        "ReviewHub: Continuing Review 10 Day Notice",
        "no-reply@example.com",
        "Continuing review due in ReviewHub before 19 August.",
        "quality",
        "Ridgeline",
        6,
      ),
    ],
    "Continuing review due 19 August",
  ),
  matter(
    "Canadian startup CRO monitoring lead",
    "sales — leads",
    "bluepeaklabs",
    [
      row(
        "Intro — monitoring capacity",
        "Owen Marsh",
        "Wants a call about monitoring capacity for a phase 1 study.",
        "sales — leads",
        "Bluepeaklabs",
        20,
      ),
    ],
  ),
  matter(
    "Nora Quinn EA recruiting process",
    "recruiting",
    "internal",
    [
      row(
        "EA candidate shortlist",
        "Morgan Ellis",
        "Three candidates ready for your first-round calls.",
        "recruiting",
        "Internal",
        9,
      ),
    ],
  ),
  matter(
    "Dashboard redesign",
    "systems (it)",
    "internal",
    [
      row(
        "Dashboard redesign scope",
        "Sam Ortega",
        "Scope agreed; estimate to follow this week.",
        "systems (it)",
        "Internal",
        40,
      ),
    ],
  ),
  matter(
    "Halcyon Kestrel embedded awards quote",
    "marketing",
    "halcyonmarketing",
    [
      row(
        "Embedded awards quote",
        "Lena Brooks",
        "Quote returned for the awards placement.",
        "marketing",
        "Halcyonmarketing",
        60,
      ),
    ],
  ),
];

atlas.push(
  ...filler("operations — studies", [
    "Litware AIA-CL300 white paper review",
    "Study RCD_1002 IRB submissions and ICF review",
    "Ridgeline ReviewHub study approvals and notices",
    "Northwind study RD005678 consolidated budget",
    "TGRP10 study operations and DMP review",
    "Northwind TIB sample collection protocol",
    "Trial-lead ingestion setup",
    "Compound B study site leadership",
  ]),
  ...filler("sales — new requests", [
    "Contoso Diagnostics specimen and sample requests",
    "Fabrikam Strep A sample request",
    "Tailspin Health specimen quotes",
    "Adventure Works specimen quote requests",
    "Northwind biospecimen meeting schedule",
    "Neurology clinical study opportunity outreach",
    "Proseware clinical study feasibility",
    "Contoso AMH study synopsis review",
    "Isotope supplier meeting dial-in",
    "Wide World Research sales inquiry",
    "Coho Bio POD assay proposal",
  ]),
  ...filler("sales — contracting", [
    "Northwind RCD_1001 Transplant Mass Spec proposal",
    "Northwind Diagnostics PO PO-1001 acknowledgement",
    "Wingtip Labs ELIA GAD65 sample pricing",
    "Lucerne NDA execution and software partnership",
    "University supplier registration portal submission",
    "Customer agreement legal review",
    "Kestrel change order legal review",
    "Adatum Information Security Terms",
  ]),
  ...filler("systems (it)", [
    "Salesforce domain ownership verification",
    "Bill.com and Workable system access",
    "HIPAA compliance platform evaluation",
    "Salesforce contract #1001 renewal decision",
    "Document management subscription renewal",
    "Backup hardware procurement",
    "Meridian Data H2 integration rollout",
  ]),
  ...filler("recruiting", [
    "Clinical Data Manager candidate Asha Iyer",
    "Senior controller candidate evaluation",
    "Project Controller candidate Felix Park referral",
    "Victor Hale recruiting referral",
  ]),
  ...filler("quality", [
    "Quality Management System SOPs, CAPAs, and CAP inspection updates",
    "Contoso post-audit reaudit scheduling",
  ]),
  ...filler("board", ["Outside counsel incentive equity structuring"]),
  ...filler("hr", ["University biology student partnership and recruiting outreach"]),
  ...filler("finance (ar/ap)", [
    "RDI unpaid bills approval and financial updates",
    "Partnership 2025 K-1 distribution",
  ]),
);

const safeToDelete: DeleteRow[] = [
  deletable(
    row(
      "Your Monthly Scribe Activity",
      "Scribe Team",
      "Automated product usage digest. Nothing to act on.",
      "systems (it)",
      "Scribe",
      4,
    ),
  ),
  deletable(
    row(
      "New candidates since August 6",
      "Workable",
      "Routine recruiting platform digest.",
      "recruiting",
      "Workable",
      7,
    ),
  ),
  deletable(
    row(
      "Weekly Usage Summary for RDI",
      "Vercel",
      "Infrastructure usage summary. No action.",
      "systems (it)",
      "Vercel",
      11,
    ),
  ),
  deletable(
    row(
      "Daily News: Diagnostics industry roundup",
      "360Dx",
      "Industry newsletter, nothing specific to you.",
      "marketing",
      "360dx",
      14,
    ),
  ),
  deletable(
    row(
      "jamie@example.com accepted your group invite",
      "Vaultly",
      "System notification confirming a completed action.",
      "systems (it)",
      "Vaultly",
      18,
    ),
  ),
];

const undecided: ConversationRow[] = [
  row(
    "Missed you — ADLM",
    "Theo Grant",
    "Networking follow-up from a vendor; no active matter.",
    "sales — leads",
    "Staffwell",
    22,
  ),
  row(
    "Resume of a friend's niece",
    "Victor Hale",
    "Personal referral for a candidate.",
    "recruiting",
    "Other",
    28,
  ),
  row(
    "Notice of Adatum Information Security Terms",
    "Morgan Ellis",
    "Needs a decision on who leads the response.",
    "quality",
    "Internal",
    33,
  ),
];

const records: ConversationRow[] = [
  row(
    "Invoice 4471 — paid",
    "QuickBooks",
    "Payment confirmation; keep for the record.",
    "finance (ar/ap)",
    "Intuit",
    16,
  ),
  row(
    "Executed NDA — Fabrikam",
    "Ian Calloway",
    "Countersigned NDA returned.",
    "sales — contracting",
    "Fabrikamdiagnostics",
    44,
  ),
];

export const sampleView: InboxView = {
  asOf: new Date().toISOString(),
  coverage: { providerTotal: 400, stored: 320, read: 320, pending: 0 },
  atlas,
  sections: functions
    .map((name) => ({
      name,
      matters: atlas.filter((m) => m.section === name),
    }))
    .filter((s) => s.matters.length > 0),
  functions,
  records,
  safeToDelete,
  undecided,
  worthReading: [],
};
