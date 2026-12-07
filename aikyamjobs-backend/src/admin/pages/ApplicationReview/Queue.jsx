import React, { useCallback, useEffect, useState } from 'react';
import {
  Main,
  Box,
  Flex,
  Typography,
  Table,
  Thead,
  Tbody,
  Tr,
  Td,
  Th,
  Button,
  Badge,
  Tabs,
  EmptyStateLayout,
} from '@strapi/design-system';

import { Page, Layouts, useFetchClient, useNotification } from '@strapi/strapi/admin';

const TABS = [
  { key: 'pending', label: 'Needs review' },
  { key: 'needs_human', label: 'Needs a person' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected_with_tips', label: 'Not a match' },
  { key: 'auto', label: 'Decided by Auto Assist' },
  { key: 'all', label: 'All' },
];

const STATUS_LABELS = {
  submitted: 'Pending',
  under_review: 'Pending',
  approved: 'Approved',
  rejected_with_tips: 'Not a match',
  rejected: 'Not a match',
  withdrawn: 'Withdrawn',
};

// Who made the call: a named person, Auto Assist or the star fast path.
// For pending ones, whether Auto Assist already flagged it for a person.
const DecidedBy = ({ item }) => {
  const d = item.decidedBy;
  if (!d) {
    if (item.assistStatus === 'needs_human') {
      return <Badge backgroundColor="warning100" textColor="warning700">🙋 Needs a person</Badge>;
    }
    if (item.assistStatus === 'proposed') {
      return <Typography variant="pi" textColor="neutral600">Auto Assist has read it</Typography>;
    }
    return <Typography variant="pi" textColor="neutral500">—</Typography>;
  }
  if (d.kind === 'auto') return <Badge backgroundColor="secondary100" textColor="secondary700">🤖 Auto Assist</Badge>;
  if (d.kind === 'star') return <Badge backgroundColor="warning100" textColor="warning700">⭐ Star (auto)</Badge>;
  return (
    <Box>
      <Typography>👤 {d.label}</Typography>
      {d.overrodeAuto && (
        <Typography variant="pi" textColor="neutral600" as="p">changed Auto Assist&rsquo;s call</Typography>
      )}
    </Box>
  );
};

const formatDate = (value) => {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const PAGE_SIZE = 20;

const Queue = ({ onSelect }) => {
  const { get } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(TABS[0].key);
  const [queue, setQueue] = useState([]);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);

  const fetchQueue = useCallback(
    async (status, p) => {
      setIsLoading(true);
      try {
        const { data } = await get(
          `/admin/application-review/queue?status=${status}&page=${p}&pageSize=${PAGE_SIZE}`
        );
        setQueue(data.queue);
        setPageCount(data.pagination?.pageCount || 1);
        setTotal(data.pagination?.total || data.queue.length);
      } catch (error) {
        toggleNotification({ type: 'warning', message: 'Could not load applications.' });
      } finally {
        setIsLoading(false);
      }
    },
    [get, toggleNotification]
  );

  useEffect(() => {
    fetchQueue(activeTab, page);
  }, [activeTab, page, fetchQueue]);

  // Tab change always resets to page 1 in the SAME state update as the tab
  // switch itself (not a separate effect reacting to activeTab) -- otherwise
  // two fetches fire back-to-back (one for the new tab at the old page, one
  // for the reset to page 1), and whichever response lands second wins,
  // which isn't guaranteed to be the page-1 one.
  const handleTabChange = (value) => {
    setActiveTab(value);
    setPage(1);
  };

  return (
    <Main>
      <Layouts.Header
        title="Application Review"
        subtitle="Score a CV against a job's requirements, leave notes, and decide — good match or not, either way the applicant hears back."
      />
      <Layouts.Action
        startActions={
          <Tabs.Root value={activeTab} onValueChange={handleTabChange} variant="simple">
            <Tabs.List aria-label="Filter by status">
              {TABS.map((t) => (
                <Tabs.Trigger key={t.key} value={t.key}>{t.label}</Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs.Root>
        }
      />
      <Layouts.Content>
        {isLoading ? (
          <Page.Loading />
        ) : queue.length === 0 ? (
          <EmptyStateLayout content="Nothing here right now." />
        ) : (
          <Table colCount={9} rowCount={queue.length}>
            <Thead>
              <Tr>
                <Th><Typography variant="sigma">Applicant</Typography></Th>
                <Th><Typography variant="sigma">Job</Typography></Th>
                <Th><Typography variant="sigma">Self-score</Typography></Th>
                <Th><Typography variant="sigma">Flags</Typography></Th>
                <Th><Typography variant="sigma">CV Mindmap</Typography></Th>
                <Th><Typography variant="sigma">Submitted</Typography></Th>
                <Th><Typography variant="sigma">Status</Typography></Th>
                <Th><Typography variant="sigma">Decided by</Typography></Th>
                <Th><VisuallyHiddenLabel /></Th>
              </Tr>
            </Thead>
            <Tbody>
              {queue.map((item) => (
                <Tr key={item.id}>
                  <Td>
                    <Typography fontWeight="semiBold">
                      {item.isStarCandidate ? '⭐ ' : ''}
                      {item.applicantName || '—'}
                    </Typography>
                    <Typography variant="pi" textColor="neutral600">{item.applicantEmail}</Typography>
                  </Td>
                  <Td>
                    <Typography>{item.jobTitle}</Typography>
                    {item.companyName && (
                      <Typography variant="pi" textColor="neutral600">{item.companyName}</Typography>
                    )}
                  </Td>
                  <Td><Typography>{item.checklistPercent}%</Typography></Td>
                  <Td>
                    {item.hasRequiredMissing && (
                      <Badge backgroundColor="warning100" textColor="warning700">
                        Missing essentials
                      </Badge>
                    )}
                  </Td>
                  <Td>
                    <Badge
                      backgroundColor={item.hasCvMindmap ? 'success100' : 'neutral150'}
                      textColor={item.hasCvMindmap ? 'success700' : 'neutral600'}
                    >
                      {item.hasCvMindmap ? 'Added' : 'Missing'}
                    </Badge>
                  </Td>
                  <Td><Typography>{formatDate(item.submittedAt)}</Typography></Td>
                  <Td>
                    <Badge
                      backgroundColor={
                        item.status === 'approved'
                          ? 'success100'
                          : item.status === 'rejected_with_tips'
                            ? 'neutral150'
                            : 'primary100'
                      }
                      textColor={
                        item.status === 'approved'
                          ? 'success700'
                          : item.status === 'rejected_with_tips'
                            ? 'neutral700'
                            : 'primary700'
                      }
                    >
                      {STATUS_LABELS[item.status] || item.status}
                    </Badge>
                  </Td>
                  <Td>
                    <DecidedBy item={item} />
                  </Td>
                  <Td>
                    <Button variant="tertiary" onClick={() => onSelect(item.id)}>
                      {item.decisionAt ? 'View / edit' : 'Review'}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
        {pageCount > 1 && (
          <Box paddingTop={4}>
            <Flex justifyContent="space-between" alignItems="center">
              <Typography variant="pi" textColor="neutral600">
                Page {page} of {pageCount} — {total} total
              </Typography>
              <Flex gap={2}>
                <Button
                  variant="tertiary"
                  size="S"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ‹ Previous
                </Button>
                <Button
                  variant="tertiary"
                  size="S"
                  disabled={page >= pageCount}
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                >
                  Next ›
                </Button>
              </Flex>
            </Flex>
          </Box>
        )}
      </Layouts.Content>
    </Main>
  );
};

const VisuallyHiddenLabel = () => (
  <Box>
    <Typography variant="sigma">Actions</Typography>
  </Box>
);

export default Queue;
