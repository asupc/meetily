import { useState, useEffect, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import {
  DEFAULT_SUMMARY_TEMPLATE_ID,
  loadWorkflowPreferences,
} from '@/lib/workflow-preferences';
import {
  SUMMARY_TEMPLATES_UPDATED_EVENT,
  SummaryTemplateInfo,
  listSummaryTemplates,
} from '@/lib/summary-templates';

export function useTemplates() {
  const [availableTemplates, setAvailableTemplates] = useState<SummaryTemplateInfo[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>(DEFAULT_SUMMARY_TEMPLATE_ID);
  const initializedRef = useRef(false);

  const refreshTemplates = useCallback(async (applyDefaultPreference = false) => {
    try {
      const [templates, workflowPrefs] = await Promise.all([
        listSummaryTemplates(),
        applyDefaultPreference ? loadWorkflowPreferences() : Promise.resolve(null),
      ]);
      setAvailableTemplates(templates);

      setSelectedTemplate((current) => {
        if (
          applyDefaultPreference &&
          workflowPrefs?.defaultSummaryTemplateId &&
          templates.some((t) => t.id === workflowPrefs.defaultSummaryTemplateId)
        ) {
          return workflowPrefs.defaultSummaryTemplateId;
        }
        if (templates.some((t) => t.id === current)) {
          return current;
        }
        if (templates.some((t) => t.id === DEFAULT_SUMMARY_TEMPLATE_ID)) {
          return DEFAULT_SUMMARY_TEMPLATE_ID;
        }
        return templates[0]?.id ?? DEFAULT_SUMMARY_TEMPLATE_ID;
      });
    } catch (error) {
      console.error('Failed to fetch templates:', error);
    }
  }, []);

  // Fetch available templates & user's default template preference on mount
  useEffect(() => {
    const isFirstLoad = !initializedRef.current;
    initializedRef.current = true;
    void refreshTemplates(isFirstLoad);

    if (typeof window === 'undefined') return;
    const handleTemplatesUpdated = () => {
      void refreshTemplates(false);
    };
    window.addEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, handleTemplatesUpdated);
    return () => {
      window.removeEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, handleTemplatesUpdated);
    };
  }, [refreshTemplates]);

  // Handle template selection
  const handleTemplateSelection = useCallback((templateId: string, templateName: string) => {
    setSelectedTemplate(templateId);
    toast.success('已选择模板', {
      description: `本次摘要将使用“${templateName}”模板`,
    });
  }, []);

  return {
    availableTemplates,
    selectedTemplate,
    handleTemplateSelection,
    refreshTemplates,
  };
}
