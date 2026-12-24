import { Store } from '@tauri-apps/plugin-store';

export interface IndustryPreset {
  id: string;
  name: string;
  description: string;
  terms: string[];
}

export interface TerminologyPreferences {
  selectedIndustries: string[];
  customTerms: string;
  autoProofreadAfterTranscription: boolean;
}

export const DEFAULT_TERMINOLOGY_PREFERENCES: TerminologyPreferences = {
  selectedIndustries: [],
  customTerms: '',
  autoProofreadAfterTranscription: true,
};

const STORE_FILE = 'preferences.json';
const STORE_KEY = 'terminology_preferences';

export const INDUSTRY_PRESETS: IndustryPreset[] = [
  {
    id: 'semiconductor',
    name: '半导体与电子制造',
    description: 'MES、PCB、SMT、Mask、COA、晶圆与产线系统术语',
    terms: [
      'MES',
      'MASS',
      'PCB',
      'SMT',
      'Mask',
      'COA',
      'SRC',
      'DMP',
      'SPC',
      'EAP',
      'CIM',
      'FDC',
      'APC',
      'AOI',
      'BGA',
      'BOM',
      'Wafer',
      'Fab',
      'Yield',
      'Lot',
      'Die',
      'PPGRV',
      'PCLG',
      'OEE',
      '良率',
      '分批',
      '晶圆',
      '光罩',
    ],
  },
  {
    id: 'software',
    name: '软件与互联网研发',
    description: '架构、云原生、数据库、AI 与研发流程缩写',
    terms: [
      'API',
      'SDK',
      'CI/CD',
      'Kubernetes',
      'K8s',
      'Docker',
      'Redis',
      'Kafka',
      'GraphQL',
      'gRPC',
      'OAuth',
      'JWT',
      'LLM',
      'RAG',
      'DevOps',
      'SLA',
      'QPS',
      'TPS',
      'ORM',
      'SQL',
      'NoSQL',
      'Webhook',
      'Microservice',
      'SSO',
    ],
  },
  {
    id: 'finance',
    name: '金融与财务',
    description: '投融资、财务指标、SaaS 增长与风控术语',
    terms: [
      'ROI',
      'IRR',
      'NPV',
      'EBITDA',
      'ROE',
      'EPS',
      'IPO',
      'PE',
      'VC',
      'SaaS',
      'GMV',
      'LTV',
      'CAC',
      'ARR',
      'MRR',
      'GAAP',
      'IFRS',
      'KYC',
      'AML',
      '坏账准备',
      '现金流',
      '毛利率',
    ],
  },
  {
    id: 'medical',
    name: '医疗与医药',
    description: '临床试验、监管审批、影像与生物医药术语',
    terms: [
      'CT',
      'MRI',
      'ICU',
      'ECG',
      'PCR',
      'DNA',
      'RNA',
      'FDA',
      'NMPA',
      'GCP',
      'GMP',
      'CRO',
      'CMO',
      'CDMO',
      'IND',
      'NDA',
      '临床试验',
      '靶向治疗',
      '免疫组化',
      '不良反应',
    ],
  },
  {
    id: 'legal',
    name: '法律与合规',
    description: '合同条款、数据合规、知识产权与争议解决',
    terms: [
      'NDA',
      'MSA',
      'SLA',
      'GDPR',
      'ISO27001',
      'SOC2',
      'IP',
      '不可抗力',
      '违约金',
      '排他条款',
      '知识产权',
      '管辖权',
      '尽职调查',
      '仲裁条款',
    ],
  },
  {
    id: 'manufacturing',
    name: '制造业与供应链',
    description: 'ERP、WMS、质量体系与生产计划术语',
    terms: [
      'ERP',
      'WMS',
      'PLM',
      'SCM',
      'MRP',
      'APS',
      'QMS',
      'IQC',
      'IPQC',
      'OQC',
      'SOP',
      'FMEA',
      '8D报告',
      'Six Sigma',
      'SKU',
      'MOQ',
      'Lead Time',
      '稼动率',
      '直通率',
    ],
  },
];

export function parseCustomTerms(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const parts = raw
    .split(/[\n\r,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(part);
    }
  }
  return result;
}

export function buildEffectiveVocabulary(prefs: TerminologyPreferences): {
  industryNames: string[];
  vocabulary: string[];
} {
  const selectedPresets = INDUSTRY_PRESETS.filter((preset) =>
    prefs.selectedIndustries.includes(preset.id)
  );
  const industryNames = selectedPresets.map((preset) => preset.name);

  // Put user custom terms / explicit mappings first so they have highest priority
  const customList = parseCustomTerms(prefs.customTerms);
  const presetTerms = selectedPresets.flatMap((preset) => preset.terms);

  const seen = new Set<string>();
  const vocabulary: string[] = [];
  for (const term of [...customList, ...presetTerms]) {
    const key = term.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      vocabulary.push(term);
    }
  }

  return { industryNames, vocabulary };
}

export async function loadTerminologyPreferences(): Promise<TerminologyPreferences> {
  try {
    const store = await Store.load(STORE_FILE);
    const saved = await store.get<Partial<TerminologyPreferences>>(STORE_KEY);
    if (!saved) {
      return { ...DEFAULT_TERMINOLOGY_PREFERENCES };
    }
    return {
      selectedIndustries: Array.isArray(saved.selectedIndustries)
        ? saved.selectedIndustries.filter((id): id is string => typeof id === 'string')
        : [],
      customTerms: typeof saved.customTerms === 'string' ? saved.customTerms : '',
      autoProofreadAfterTranscription:
        typeof saved.autoProofreadAfterTranscription === 'boolean'
          ? saved.autoProofreadAfterTranscription
          : true,
    };
  } catch (err) {
    console.warn('Failed to load terminology preferences:', err);
    return { ...DEFAULT_TERMINOLOGY_PREFERENCES };
  }
}

export const TERMINOLOGY_PREFS_UPDATED_EVENT = 'meetily:terminology-preferences-updated';

export async function saveTerminologyPreferences(
  prefs: TerminologyPreferences
): Promise<void> {
  try {
    const store = await Store.load(STORE_FILE);
    await store.set(STORE_KEY, prefs);
    await store.save();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(TERMINOLOGY_PREFS_UPDATED_EVENT, { detail: prefs }));
    }
  } catch (err) {
    console.error('Failed to save terminology preferences:', err);
  }
}
