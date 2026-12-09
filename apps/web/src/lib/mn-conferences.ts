/* Minnesota high-school athletic conferences (GoBound, 2026-12-04), A-Z.
   Settings -> High Schools uses this for the Conference picker, and the High
   School drop-down shows each conference's logo on its heading. Logos live
   in public/hs-logos/conf/. A conference GoBound lists without member schools
   (e.g. Northwest Diamond) is still here so a coach can file schools under it. */

export interface MnConference {
  name: string;
  abbrev: string;
  logo: string | null;
}

export const MN_CONFERENCES: MnConference[] = [
  { name: "Agassiz Valley", abbrev: "AV", logo: null },
  { name: "Arrowhead", abbrev: "AC", logo: null },
  { name: "Big Nine", abbrev: "BNC", logo: "/hs-logos/conf/big-nine.webp" },
  { name: "Big South", abbrev: "BSC", logo: "/hs-logos/conf/big-south.webp" },
  { name: "Camden", abbrev: "CAM", logo: null },
  { name: "Central Lakes", abbrev: "CLC", logo: "/hs-logos/conf/central-lakes.webp" },
  { name: "Central Minnesota", abbrev: "CMC", logo: "/hs-logos/conf/central-minnesota.webp" },
  { name: "Eastern Minnesota Athletic", abbrev: "EMAC", logo: null },
  { name: "Gopher", abbrev: "GOC", logo: "/hs-logos/conf/gopher.webp" },
  { name: "Granite Ridge", abbrev: "GRC", logo: "/hs-logos/conf/granite-ridge.webp" },
  { name: "Great River", abbrev: "GRC", logo: "/hs-logos/conf/great-river.webp" },
  { name: "Heart O' Lakes", abbrev: "HOLC", logo: "/hs-logos/conf/heart-o-lakes.webp" },
  { name: "Hiawatha Valley", abbrev: "HVL", logo: null },
  { name: "Independent", abbrev: "indmn", logo: null },
  { name: "Independent Metro Athletic", abbrev: "IMAC", logo: "/hs-logos/conf/independent-metro-athletic.webp" },
  { name: "Iron Range", abbrev: "IRC", logo: null },
  { name: "Lake", abbrev: "LKC", logo: "/hs-logos/conf/lake.webp" },
  { name: "Lake Superior", abbrev: "LSC", logo: null },
  { name: "Little Eight", abbrev: "LEC", logo: null },
  { name: "Mariucci", abbrev: "MC", logo: null },
  { name: "Metro East", abbrev: "MEC", logo: "/hs-logos/conf/metro-east.webp" },
  { name: "Metro West", abbrev: "MWC", logo: "/hs-logos/conf/metro-west.webp" },
  { name: "Mid-Northwest", abbrev: "MNW", logo: null },
  { name: "Minneapolis City", abbrev: "MCC", logo: "/hs-logos/conf/minneapolis-city.webp" },
  { name: "Minnesota Christian Athletic Conference", abbrev: "MCAC", logo: null },
  { name: "Minnesota Classic Athletic Association", abbrev: "MCAA", logo: "/hs-logos/conf/minnesota-classic-athletic-association.webp" },
  { name: "Mississippi 8", abbrev: "M8C", logo: "/hs-logos/conf/mississippi-8.webp" },
  { name: "North Star", abbrev: "NSC", logo: null },
  { name: "Northern Galaxy", abbrev: "NGC", logo: null },
  { name: "Northern Lakes", abbrev: "NLC", logo: null },
  { name: "Northland", abbrev: "NLC", logo: null },
  { name: "Northwest", abbrev: "NW", logo: null },
  { name: "Northwest Diamond", abbrev: "NWD", logo: null },
  { name: "Northwest Suburban", abbrev: "NWSC", logo: "/hs-logos/conf/northwest-suburban.webp" },
  { name: "Park Region", abbrev: "PRC", logo: null },
  { name: "Pine to Prairie", abbrev: "PTPC", logo: "/hs-logos/conf/pine-to-prairie.webp" },
  { name: "Polar", abbrev: "POC", logo: null },
  { name: "Polar North", abbrev: "PN", logo: null },
  { name: "Prairie", abbrev: "PC", logo: null },
  { name: "Red Rock", abbrev: "RRC", logo: null },
  { name: "Saint Paul Public Schools", abbrev: "SPPSC", logo: null },
  { name: "Skyline", abbrev: "SKYC", logo: "/hs-logos/conf/skyline.webp" },
  { name: "South Central", abbrev: "SCC", logo: null },
  { name: "South Suburban", abbrev: "SSC", logo: "/hs-logos/conf/south-suburban.webp" },
  { name: "Southeast", abbrev: "SEC", logo: null },
  { name: "St. Paul City", abbrev: "SPCC", logo: "/hs-logos/conf/st-paul-city.webp" },
  { name: "Suburban East", abbrev: "SEC", logo: "/hs-logos/conf/suburban-east.webp" },
  { name: "Three Rivers", abbrev: "TRC", logo: "/hs-logos/conf/three-rivers.webp" },
  { name: "Tomahawk Valley", abbrev: "TVC", logo: "/hs-logos/conf/tomahawk-valley.webp" },
  { name: "Tri-Metro", abbrev: "TMC", logo: "/hs-logos/conf/tri-metro.webp" },
  { name: "Valley Plains West", abbrev: "VPWC", logo: null },
  { name: "West Central", abbrev: "WCC", logo: "/hs-logos/conf/west-central.webp" },
  { name: "Wright County", abbrev: "WCC", logo: "/hs-logos/conf/wright-county.webp" },
];

const BY_NAME = new Map(MN_CONFERENCES.map((c) => [c.name, c]));

export function mnConference(name: string | null | undefined): MnConference | undefined {
  return name ? BY_NAME.get(name) : undefined;
}
