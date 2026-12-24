import { useState, useEffect, useCallback } from 'react';
import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import {
  DEFAULT_SUMMARY_TEMPLATE_ID,
  loadWorkflowPreferences,
} from '@/lib/workflow-preferences';

export function useTemplates() {
  const [availableTemplates, setAvailableTemplates] = useState<Array<{
    id: string;
    name: string;
    description: string;
  }>>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>(DEFAULT_SUMMARY_TEMPLATE_ID);

  // Fetch available templates & user's default template preference on mount
  useEffect(() => {
    const fetchTemplates = async () => {
      try {
        const [templates, workflowPrefs] = await Promise.all([
          invokeTauri('api_list_templates') as Promise<Array<{
            id: string;
            name: string;
            description: string;
          }>>,
          loadWorkflowPreferences(),
        ]);
        console.log('Available templates:', templates);
        setAvailableTemplates(templates);
        if (
          workflowPrefs.defaultSummaryTemplateId &&
          templates.some((t) => t.id === workflowPrefs.defaultSummaryTemplateId)
        ) {
          setSelectedTemplate(workflowPrefs.defaultSummaryTemplateId);
        }
      } catch (error) {
        console.error('Failed to fetch templates:', error);
      }
    };
    fetchTemplates();
  }, []);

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
  };
}
