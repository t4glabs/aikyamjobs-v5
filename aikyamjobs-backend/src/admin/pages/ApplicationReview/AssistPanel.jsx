import React from 'react';
import { Box, Flex, Typography, Badge, Divider } from '@strapi/design-system';

/**
 * Auto Assist's read of one application (src/assist). What it shows depends
 * on the state, see review.js assistView():
 *   - Shadow, not yet decided: hidden on purpose, so the reviewer forms their
 *     own read first (same idea as the self-score reveal)
 *   - left for a person: just the reason
 *   - decided (by anyone): the full read, and whether it agrees
 */

const OUTCOME = { approved: 'Good match', rejected_with_tips: 'Not a match', needs_human: 'Left for a person' };
const SHORTLIST = ['Would not forward', 'Unlikely', 'Likely', 'Definitely'];

const pct = (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '—');

const tickLabel = (item) => {
  if (item.kind === 'declaration') return 'Taken from applicant';
  if (item.autoTick === true) return 'Shown';
  if (item.autoTick === false) return 'Not shown';
  return 'Unsure';
};

const Lines = ({ title, text }) =>
  text ? (
    <Box paddingTop={2}>
      <Typography variant="sigma" textColor="neutral600">{title}</Typography>
      {text.split('\n').filter(Boolean).map((line, i) => (
        <Typography key={i} as="p" variant="omega" paddingTop={1}>• {line}</Typography>
      ))}
    </Box>
  ) : null;

const AssistPanel = ({ assist }) => {
  if (!assist) return null;

  if (assist.hidden) {
    return (
      <Box background="neutral100" hasRadius padding={4}>
        <Typography variant="omega">
          🤖 Auto Assist (Shadow mode) has read this application. Its suggestion appears here after you
          decide, so it doesn&rsquo;t sway your own read.
        </Typography>
      </Box>
    );
  }

  if (assist.status === 'needs_human' || assist.status === 'error') {
    return (
      <Box background="warning100" hasRadius padding={4}>
        <Typography variant="omega" fontWeight="semiBold">🙋 Auto Assist left this one for a person</Typography>
        {(assist.reasons || []).map((r, i) => (
          <Typography key={i} as="p" variant="pi" paddingTop={1}>• {r}</Typography>
        ))}
      </Box>
    );
  }

  return (
    <Box background="neutral0" hasRadius borderColor="neutral150" padding={5}>
      <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
        <Typography variant="delta">🤖 Auto Assist&rsquo;s read</Typography>
        <Flex gap={2}>
          {assist.proposal && <Badge>{OUTCOME[assist.proposal] || assist.proposal}</Badge>}
          {assist.agreesWithDecision === true && <Badge backgroundColor="success100" textColor="success700">Agrees with the decision</Badge>}
          {assist.agreesWithDecision === false && <Badge backgroundColor="danger100" textColor="danger700">Differs from the decision</Badge>}
        </Flex>
      </Flex>
      <Typography as="p" variant="pi" textColor="neutral600" paddingTop={1}>
        Approve likelihood {pct(assist.pApprove)}
        {assist.strictness ? ` · strictness ${assist.strictness}` : ''}
        {typeof assist.shortlist === 'number' ? ` · recruiter read: ${SHORTLIST[Math.round(assist.shortlist)] || '—'}` : ''}
        {assist.mode ? ` · ${assist.mode} mode` : ''}
        {assist.tips?.source ? ` · tips by ${assist.tips.source === 'claude' ? 'Claude' : 'pre-written bank'}` : ''}
      </Typography>
      {assist.overridden && (
        <Typography as="p" variant="pi" textColor="neutral600" paddingTop={1}>
          A person changed this from {OUTCOME[assist.overridden.from] || assist.overridden.from} to{' '}
          {OUTCOME[assist.overridden.to] || assist.overridden.to}.
        </Typography>
      )}
      {(assist.reasons || []).length > 0 && (
        <Typography as="p" variant="pi" paddingTop={1}>{assist.reasons.join(' ')}</Typography>
      )}

      {(assist.items || []).length > 0 && (
        <Box paddingTop={3}>
          <Divider />
          {assist.items.map((item, i) => (
            <Flex key={i} justifyContent="space-between" gap={3} paddingTop={2}>
              <Typography variant="omega">
                {item.label}
                {item.required ? ' (essential)' : ''}
              </Typography>
              <Typography variant="pi" textColor="neutral600" style={{ whiteSpace: 'nowrap' }}>
                {tickLabel(item)}
                {item.kind !== 'declaration' && typeof item.prob === 'number' ? ` · ${pct(item.prob)}` : ''}
                {item.detail?.yearsNeeded ? ` · ${item.detail.relevantYears} of ${item.detail.yearsNeeded} yrs` : ''}
              </Typography>
            </Flex>
          ))}
        </Box>
      )}

      {assist.tips && (
        <Box paddingTop={3}>
          <Divider />
          <Lines title="Drafted strengths" text={assist.tips.leadWithThese} />
          <Lines title="Drafted fixes" text={assist.tips.fixBeforeSending} />
        </Box>
      )}
    </Box>
  );
};

export default AssistPanel;
