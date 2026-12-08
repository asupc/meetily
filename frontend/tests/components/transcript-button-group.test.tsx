import React from 'react';
import { afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { TranscriptButtonGroup } from '../../src/components/MeetingDetails/TranscriptButtonGroup';

let renderer: ReactTestRenderer | undefined;

afterEach(async () => {
  if (renderer) {
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
});

function getButtonLabels(root: ReactTestRenderer['root']): string[] {
  return root.findAllByType('button').map((btn) =>
    btn
      .findAllByType('span')
      .map((span) => String(span.props.children))
      .join(''),
  );
}

test('已有转录内容的会议仍显示“重新转录”按钮并允许再次转录', async () => {
  const onOpenRetranscribe = mock(() => {});

  await act(async () => {
    renderer = create(
      <TranscriptButtonGroup
        transcriptCount={42}
        onCopyTranscript={() => {}}
        onOpenMeetingFolder={async () => {}}
        meetingId="meeting-1"
        meetingFolderPath="D:\\recordings\\meeting-1"
        onOpenRetranscribe={onOpenRetranscribe}
      />,
    );
  });

  const labels = getButtonLabels(renderer!.root);
  expect(labels).toEqual(['复制', '录音', '重新转录']);

  const retranscribeButton = renderer!.root.findAllByType('button')[2];
  expect(retranscribeButton.props.disabled).toBeFalsy();
  await act(async () => retranscribeButton.props.onClick());
  expect(onOpenRetranscribe).toHaveBeenCalledTimes(1);
});

test('无转录内容但有录音目录时显示“模型转录”按钮', async () => {
  await act(async () => {
    renderer = create(
      <TranscriptButtonGroup
        transcriptCount={0}
        onCopyTranscript={() => {}}
        onOpenMeetingFolder={async () => {}}
        meetingId="meeting-2"
        meetingFolderPath="D:\\recordings\\meeting-2"
        onOpenRetranscribe={() => {}}
      />,
    );
  });

  expect(getButtonLabels(renderer!.root)).toEqual(['复制', '录音', '模型转录']);
});

test('缺少录音目录时不显示重新转录按钮', async () => {
  await act(async () => {
    renderer = create(
      <TranscriptButtonGroup
        transcriptCount={10}
        onCopyTranscript={() => {}}
        onOpenMeetingFolder={async () => {}}
        meetingId="meeting-3"
        meetingFolderPath={null}
        onOpenRetranscribe={() => {}}
      />,
    );
  });

  expect(getButtonLabels(renderer!.root)).toEqual(['复制', '录音']);
});
