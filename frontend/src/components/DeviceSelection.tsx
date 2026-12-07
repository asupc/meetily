import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { RefreshCw, Mic, Speaker, CircleHelp } from 'lucide-react';
import { AudioLevelMeter, CompactAudioLevelMeter } from './AudioLevelMeter';
import { AudioBackendSelector } from './AudioBackendSelector';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  AudioDevice,
  SelectedDevices,
  decodeDeviceOption,
  deviceLabel,
  encodeDeviceOption,
  fetchAudioDevices,
  isDeviceAvailable,
  cachedDeviceLabel,
} from '@/lib/audioDevices';

export type { AudioDevice, SelectedDevices };

export interface AudioLevelData {
  device_name: string;
  device_type: string;
  rms_level: number;
  peak_level: number;
  is_active: boolean;
}

export interface AudioLevelUpdate {
  timestamp: number;
  levels: AudioLevelData[];
}

interface DeviceSelectionProps {
  selectedDevices: SelectedDevices;
  onDeviceChange: (devices: SelectedDevices) => void;
  disabled?: boolean;
}

export function DeviceSelection({ selectedDevices, onDeviceChange, disabled = false }: DeviceSelectionProps) {
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [audioLevels, setAudioLevels] = useState<Map<string, AudioLevelData>>(new Map());
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [showLevels, setShowLevels] = useState(false);

  // Filter devices by type
  const inputDevices = devices.filter(device => device.device_type === 'Input');
  const outputDevices = devices.filter(device => device.device_type === 'Output');

  // Fetch available audio devices
  const fetchDevices = async () => {
    try {
      setError(null);
      const result = await fetchAudioDevices();
      setDevices(result);
      console.log('Fetched audio devices:', result);
    } catch (err) {
      console.error('Failed to fetch audio devices:', err);
      setError('加载音频设备失败，请检查系统音频设置。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Load devices on component mount
  useEffect(() => {
    fetchDevices();
  }, []);

  // Set up audio level event listener
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const setupAudioLevelListener = async () => {
      try {
        unlisten = await listen<AudioLevelUpdate>('audio-levels', (event) => {
          const levelUpdate = event.payload;
          const newLevels = new Map<string, AudioLevelData>();

          levelUpdate.levels.forEach(level => {
            newLevels.set(level.device_name, level);
          });

          setAudioLevels(newLevels);
        });
      } catch (err) {
        console.error('Failed to setup audio level listener:', err);
      }
    };

    setupAudioLevelListener();

    // Cleanup function
    return () => {
      if (unlisten) {
        unlisten();
      }
      // Stop monitoring when component unmounts
      if (isMonitoring) {
        stopAudioLevelMonitoring();
      }
    };
  }, [isMonitoring]);

  // Handle device refresh
  const handleRefresh = async () => {
    setRefreshing(true);
    await fetchDevices();
  };

  // Handle microphone device selection
  const handleMicDeviceChange = (optionValue: string) => {
    const deviceName = decodeDeviceOption(optionValue);
    if (deviceName === undefined) return;
    const newDevices = {
      ...selectedDevices,
      micDevice: deviceName
    };
    onDeviceChange(newDevices);
  };

  // Handle system audio device selection
  const handleSystemDeviceChange = (optionValue: string) => {
    const deviceName = decodeDeviceOption(optionValue);
    if (deviceName === undefined) return;
    const newDevices = {
      ...selectedDevices,
      systemDevice: deviceName
    };
    onDeviceChange(newDevices);
  };

  // Start audio level monitoring
  const startAudioLevelMonitoring = async () => {
    try {
      // Only monitor input devices for now (microphones)
      const deviceNames = inputDevices.map(device => device.name);
      if (deviceNames.length === 0) {
        setError('未找到可监听的麦克风设备');
        return;
      }

      await invoke('start_audio_level_monitoring', { deviceNames });
      setIsMonitoring(true);
      setShowLevels(true);
      console.log('Started audio level monitoring for input devices:', deviceNames);
    } catch (err) {
      console.error('Failed to start audio level monitoring:', err);
      setError('无法启动音量电平监听');
    }
  };

  // Stop audio level monitoring
  const stopAudioLevelMonitoring = async () => {
    try {
      await invoke('stop_audio_level_monitoring');
      setIsMonitoring(false);
      setAudioLevels(new Map());
      console.log('Stopped audio level monitoring');
    } catch (err) {
      console.error('Failed to stop audio level monitoring:', err);
    }
  };

  // Toggle audio level monitoring
  const toggleAudioLevelMonitoring = async () => {
    if (isMonitoring) {
      await stopAudioLevelMonitoring();
    } else {
      await startAudioLevelMonitoring();
    }
  };

  if (loading) {
    return (
      <div className="p-4 space-y-4">
        <div className="animate-pulse">
          <div className="h-4 bg-border rounded w-1/3 mb-4"></div>
          <div className="h-10 bg-border rounded mb-3"></div>
          <div className="h-10 bg-border rounded"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium text-foreground">音频设备</h4>
        <div className="flex items-center space-x-2">
          {/* TODO: Monitoring */}
          {/* <button */}
          {/*   onClick={toggleAudioLevelMonitoring} */}
          {/*   disabled={disabled || inputDevices.length === 0} */}
          {/*   className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${ */}
          {/*     isMonitoring */}
          {/*       ? 'bg-red-100 text-red-700 hover:bg-red-200' */}
          {/*       : 'bg-green-100 text-green-700 hover:bg-green-200' */}
          {/*   } disabled:pointer-events-none disabled:opacity-50`} */}
          {/*   title={inputDevices.length === 0 ? 'No microphones available to test' : ''} */}
          {/* > */}
          {/*   {isMonitoring ? 'Stop Test' : 'Test Mic'} */}
          {/* </button> */}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing || disabled}
            title="刷新设备列表"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border bg-card dark:bg-secondary/70 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent transition-colors disabled:pointer-events-none disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>刷新设备</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Microphone Selection */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <Label htmlFor="mic-selection" className="text-sm font-medium text-foreground">
              麦克风 <span className="text-xs font-normal text-muted-foreground">(Microphone)</span>
            </Label>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="关于麦克风选择"
                  className="text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-full"
                >
                  <CircleHelp aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                选择要录制的麦克风，默认选项将跟随系统当前麦克风设置。
              </TooltipContent>
            </Tooltip>
          </div>
          <Select
            value={encodeDeviceOption(selectedDevices.micDevice)}
            onValueChange={handleMicDeviceChange}
            disabled={disabled}
          >
            <SelectTrigger id="mic-selection" className="w-full">
              <SelectValue placeholder="选择麦克风" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={encodeDeviceOption(null)}>默认麦克风</SelectItem>
              {selectedDevices.micDevice &&
                !isDeviceAvailable(devices, 'Input', selectedDevices.micDevice) && (
                  <SelectItem value={encodeDeviceOption(selectedDevices.micDevice)}>
                    {cachedDeviceLabel(selectedDevices.micDevice)}（当前不可用，请重新选择）
                  </SelectItem>
                )}
              {inputDevices.map((device) => (
                <SelectItem
                  key={device.name}
                  value={encodeDeviceOption(device.name)}
                >
                  {deviceLabel(device)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {inputDevices.length === 0 && (
            <p className="text-xs text-muted-foreground">未找到麦克风设备</p>
          )}

          {/* Audio Level Meters for Input Devices */}
          {showLevels && inputDevices.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-border">
              <p className="text-xs text-muted-foreground font-medium">麦克风音量：</p>
              {inputDevices.map((device) => {
                const levelData = audioLevels.get(device.name);
                return (
                  <div key={`level-${device.name}`} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground truncate max-w-[200px]">
                        {deviceLabel(device)}
                      </span>
                      {levelData && (
                        <CompactAudioLevelMeter
                          rmsLevel={levelData.rms_level}
                          peakLevel={levelData.peak_level}
                          isActive={levelData.is_active}
                        />
                      )}
                    </div>
                    {levelData && (
                      <AudioLevelMeter
                        rmsLevel={levelData.rms_level}
                        peakLevel={levelData.peak_level}
                        isActive={levelData.is_active}
                        deviceName={deviceLabel(device)}
                        size="small"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* System Audio Selection */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Speaker className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <Label htmlFor="system-selection" className="text-sm font-medium text-foreground">
              系统音频 <span className="text-xs font-normal text-muted-foreground">(System Audio)</span>
            </Label>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="关于系统音频选择"
                  className="text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-full"
                >
                  <CircleHelp aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                选择要录制的系统音频输出，默认选项将跟随系统当前输出设备。
              </TooltipContent>
            </Tooltip>
          </div>

          <Select
            value={encodeDeviceOption(selectedDevices.systemDevice)}
            onValueChange={handleSystemDeviceChange}
            disabled={disabled}
          >
            <SelectTrigger id="system-selection" className="w-full">
              <SelectValue placeholder="选择系统音频" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={encodeDeviceOption(null)}>默认系统音频</SelectItem>
              {selectedDevices.systemDevice &&
                !isDeviceAvailable(devices, 'Output', selectedDevices.systemDevice) && (
                  <SelectItem value={encodeDeviceOption(selectedDevices.systemDevice)}>
                    {cachedDeviceLabel(selectedDevices.systemDevice)}（当前不可用，请重新选择）
                  </SelectItem>
                )}
              {outputDevices.map((device) => (
                <SelectItem
                  key={device.name}
                  value={encodeDeviceOption(device.name)}
                >
                  {deviceLabel(device)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {outputDevices.length === 0 && (
            <p className="text-xs text-muted-foreground">未找到系统音频设备</p>
          )}
        </div>
      </div>

      {/* Backend Selection - available on all platforms */}
      {!disabled && (
        <div className="pt-3 border-t border-border">
          <AudioBackendSelector disabled={disabled} />
        </div>
      )}

      {/* Info text */}
      <div className="text-xs text-muted-foreground space-y-1 pt-1">
        <p>• <strong className="text-foreground/80">麦克风：</strong>录制你的声音和环境声</p>
        <p>• <strong className="text-foreground/80">系统音频：</strong>录制电脑播放的声音（会议通话、视频音频等）</p>
      </div>
    </div>
  );
}
