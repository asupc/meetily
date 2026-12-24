import { describe, expect, test } from 'bun:test';
import {
  INDUSTRY_PRESETS,
  buildEffectiveVocabulary,
  countMatchingTerms,
  filterPresetTermGroups,
  getIndustryPresetById,
  parseCustomTerms,
} from '../../src/lib/terminology-preferences';

describe('INDUSTRY_PRESETS', () => {
  test('retains all original industry IDs and expands coverage to 12 industries', () => {
    const ids = INDUSTRY_PRESETS.map((preset) => preset.id);
    for (const legacyId of [
      'semiconductor',
      'software',
      'finance',
      'medical',
      'legal',
      'manufacturing',
    ]) {
      expect(ids).toContain(legacyId);
    }
    expect(INDUSTRY_PRESETS.length).toBeGreaterThanOrEqual(12);
  });

  test('every industry preset has grouped terms matching flat terms without case-insensitive duplicates', () => {
    for (const preset of INDUSTRY_PRESETS) {
      expect(preset.groups.length).toBeGreaterThan(0);
      expect(preset.terms.length).toBeGreaterThanOrEqual(40);

      const flattened = preset.groups.flatMap((group) => group.terms);
      expect(flattened).toEqual(preset.terms);

      const lowerSet = new Set(preset.terms.map((term) => term.toLowerCase()));
      expect(lowerSet.size).toBe(preset.terms.length);
    }
  });

  test('preserves key legacy terms inside original industries', () => {
    expect(getIndustryPresetById('semiconductor')?.terms).toEqual(
      expect.arrayContaining(['MES', 'MASS', 'PCB', 'SMT', 'Mask', 'COA', 'Wafer', '良率', '光罩'])
    );
    expect(getIndustryPresetById('software')?.terms).toEqual(
      expect.arrayContaining(['API', 'Kubernetes', 'K8s', 'LLM', 'RAG', 'gRPC'])
    );
    expect(getIndustryPresetById('finance')?.terms).toEqual(
      expect.arrayContaining(['ROI', 'EBITDA', 'IPO', 'GAAP', '坏账准备'])
    );
    expect(getIndustryPresetById('medical')?.terms).toEqual(
      expect.arrayContaining(['FDA', 'NMPA', 'GCP', 'CDMO', '靶向治疗'])
    );
    expect(getIndustryPresetById('legal')?.terms).toEqual(
      expect.arrayContaining(['NDA', 'GDPR', 'ISO27001', '不可抗力'])
    );
    expect(getIndustryPresetById('manufacturing')?.terms).toEqual(
      expect.arrayContaining(['ERP', 'WMS', 'FMEA', '8D报告', '稼动率'])
    );
  });
});

describe('terminology filtering and vocabulary building', () => {
  test('filterPresetTermGroups filters case-insensitively and omits empty groups', () => {
    const semiconductor = getIndustryPresetById('semiconductor')!;
    const filtered = filterPresetTermGroups(semiconductor, 'euv');
    expect(filtered.length).toBe(1);
    expect(filtered[0].terms).toContain('EUV');
    expect(countMatchingTerms(semiconductor, 'euv')).toBe(1);
    expect(countMatchingTerms(semiconductor, '')).toBe(semiconductor.terms.length);
  });

  test('buildEffectiveVocabulary prioritizes custom terms and deduplicates across presets', () => {
    const result = buildEffectiveVocabulary({
      selectedIndustries: ['semiconductor', 'manufacturing'],
      customTerms: '马斯克 => Mask, mes, 自定义词',
      autoProofreadAfterTranscription: true,
    });

    expect(result.industryNames).toEqual(['半导体与电子制造', '制造业与供应链']);
    expect(result.vocabulary[0]).toBe('马斯克 => Mask');
    expect(result.vocabulary[1]).toBe('mes');
    expect(result.vocabulary[2]).toBe('自定义词');
    // Case-insensitive deduplication: 'MES' from preset should not duplicate 'mes'
    const mesCount = result.vocabulary.filter((term) => term.toLowerCase() === 'mes').length;
    expect(mesCount).toBe(1);
  });

  test('parseCustomTerms handles mixed Chinese and English separators', () => {
    expect(parseCustomTerms('MES, Mask；COA\nMIO，MES')).toEqual(['MES', 'Mask', 'COA', 'MIO']);
  });
});
