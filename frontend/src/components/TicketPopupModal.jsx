import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  Ticket,
  AlertCircle,
  Clock,
  CheckCircle2,
  XCircle,
  Send,
  Check,
  ChevronDown,
  ChevronRight,
  Filter,
  Search,
  MessageSquare,
  FileEdit,
  Shield,
  Layers,
  Building2,
  Calendar,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  HelpCircle,
  Receipt,
  Wrench,
  Monitor,
  Package,
  UserCheck,
  ShieldAlert,
} from 'lucide-react';
import {
  fetchSupportTickets,
  createSupportTicket,
  approveSupportTicket,
  rejectSupportTicket,
  resolveSupportTicket,
  addSupportTicketNote,
} from '../api';

// Nature of Ticket Presets with Icons & Paired Issue Types
export const TICKET_NATURES = [
  {
    id: 'past_bill_edit',
    label: 'Past Bill Edit',
    Icon: Receipt,
    color: '#0284c7',
    badgeBg: 'rgba(2, 132, 199, 0.12)',
    subtypes: [
      'Wrong Payment Mode (Cash/UPI/Card)',
      'Item Return / Exchange Adjustment',
      'Incorrect Discount / Price',
      'Duplicate Bill / Cancellation',
      'Wrong Customer Details',
      'Missing Item in Bill',
      'Other Billing Correction',
    ],
  },
  {
    id: 'operational',
    label: 'Operational Blocker',
    Icon: AlertTriangle,
    color: '#e11d48',
    badgeBg: 'rgba(225, 29, 72, 0.12)',
    subtypes: [
      'Store Opening / Register Issue',
      'Cash Drawer / Shift Mismatch',
      'Vendor / Customer Escalation',
      'Process Blockage',
      'Other Operational Issue',
    ],
  },
  {
    id: 'it_pos',
    label: 'IT / POS & Hardware',
    Icon: Monitor,
    color: '#7c3aed',
    badgeBg: 'rgba(124, 58, 237, 0.12)',
    subtypes: [
      'POS Printer Offline / Malfunction',
      'Barcode Scanner Unresponsive',
      'Internet / Network Outage',
      'System Lag / Crash',
      'Card Machine / UPI QR Issue',
      'Other Hardware Fault',
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory / Discrepancy',
    Icon: Package,
    color: '#d97706',
    badgeBg: 'rgba(217, 119, 6, 0.12)',
    subtypes: [
      'Missing / Uncounted Stock',
      'Damaged / Broken Goods',
      'Wrong Barcode / Price Tag',
      'Stock Transfer Discrepancy',
      'Supplier Delivery Variance',
      'Other Stock Issue',
    ],
  },
  {
    id: 'maintenance',
    label: 'Maintenance & Facility',
    Icon: Wrench,
    color: '#f59e0b',
    badgeBg: 'rgba(245, 158, 11, 0.12)',
    subtypes: [
      'Lighting / Electrical Problem',
      'Air Conditioning / Climate Issue',
      'Shelving / Furniture Damage',
      'Cleaning / Waste Management',
      'Security Camera / Lock Issue',
      'Other Facility Maintenance',
    ],
  },
  {
    id: 'hr_payroll',
    label: 'HR / Payroll / Shift',
    Icon: UserCheck,
    color: '#059669',
    badgeBg: 'rgba(5, 150, 105, 0.12)',
    subtypes: [
      'Shift Swap / Timing Request',
      'Punch / Attendance Regularization',
      'Overtime / Allowance Query',
      'Leave Balance / Absence Note',
      'ID Card / RFID Device Issue',
      'Other HR Request',
    ],
  },
  {
    id: 'safety',
    label: 'Safety & Hazard',
    Icon: ShieldAlert,
    color: '#dc2626',
    badgeBg: 'rgba(220, 38, 38, 0.12)',
    subtypes: [
      'Slip / Trip Hazard',
      'Exposed Wiring',
      'Fire Extinguisher / Exit Obstruction',
      'First Aid / Medical Event',
      'Other Safety Concern',
    ],
  },
  {
    id: 'other',
    label: 'General Request / Other',
    Icon: HelpCircle,
    color: '#64748b',
    badgeBg: 'rgba(100, 116, 139, 0.12)',
    subtypes: [
      'Policy Clarification',
      'Customer Feedback / Request',
      'Special Permission',
      'General Suggestion',
      'Other Unlisted Issue',
    ],
  },
];

function getNatureMeta(natureId) {
  return TICKET_NATURES.find((n) => n.id === natureId) || TICKET_NATURES[TICKET_NATURES.length - 1];
}

function getStatusBadge(status) {
  switch (status) {
    case 'pending':
      return {
        label: 'Pending Review',
        color: '#d97706',
        bg: 'rgba(217, 119, 6, 0.14)',
        border: 'rgba(217, 119, 6, 0.3)',
      };
    case 'ongoing':
      return {
        label: 'On-going',
        color: '#0284c7',
        bg: 'rgba(2, 132, 199, 0.14)',
        border: 'rgba(2, 132, 199, 0.3)',
      };
    case 'resolved':
      return {
        label: 'Resolved',
        color: '#059669',
        bg: 'rgba(5, 150, 105, 0.14)',
        border: 'rgba(5, 150, 105, 0.3)',
      };
    case 'rejected':
      return {
        label: 'Rejected',
        color: '#dc2626',
        bg: 'rgba(220, 38, 38, 0.14)',
        border: 'rgba(220, 38, 38, 0.3)',
      };
    default:
      return {
        label: status || 'Unknown',
        color: '#64748b',
        bg: 'rgba(100, 116, 139, 0.14)',
        border: 'rgba(100, 116, 139, 0.3)',
      };
  }
}

function formatTicketDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso;
  }
}

export default function TicketPopupModal({ currentUser, isReviewer, onClose, onTicketsUpdated }) {
  // Navigation & Tabs
  const [activeTab, setActiveTab] = useState(isReviewer ? 'review_queue' : 'create');
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  // Reviewer Filters
  const [statusFilter, setStatusFilter] = useState('all');
  const [natureFilter, setNatureFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Creation Form State
  const [selectedNature, setSelectedNature] = useState('past_bill_edit');
  const [selectedSubtype, setSelectedSubtype] = useState(TICKET_NATURES[0].subtypes[0]);
  const [customSubtype, setCustomSubtype] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('normal');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Action State (Approve / Reject / Resolve / Note)
  const [actionTicketId, setActionTicketId] = useState(null);
  const [actionType, setActionType] = useState(null); // 'approve' | 'reject' | 'resolve' | 'note'
  const [actionNote, setActionNote] = useState('');
  const [isActionLoading, setIsActionLoading] = useState(false);

  // Expanded ticket details in list
  const [expandedTicketId, setExpandedTicketId] = useState(null);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Load tickets
  const loadTickets = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchSupportTickets();
      setTickets(Array.isArray(data) ? data : []);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to load tickets.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  // Handle nature change in form
  const handleNatureSelect = (natureId) => {
    setSelectedNature(natureId);
    const meta = getNatureMeta(natureId);
    setSelectedSubtype(meta.subtypes[0] || '');
    setCustomSubtype('');
  };

  // Submit new ticket
  const handleCreateTicket = async (e) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const finalIssueType = selectedSubtype === 'Other' || selectedSubtype.includes('Other')
      ? (customSubtype.trim() || selectedSubtype)
      : selectedSubtype;

    if (!description.trim()) {
      setErrorMsg('Please provide a detailed description of the issue.');
      return;
    }

    setIsSubmitting(true);
    try {
      const created = await createSupportTicket({
        nature: selectedNature,
        issue_type: finalIssueType,
        subject: subject.trim() || `${finalIssueType} - ${description.trim().slice(0, 35)}`,
        description: description.trim(),
        priority,
      });

      setSuccessMsg(`Ticket ${created.ticket_number} created successfully! Awaiting review.`);
      setDescription('');
      setSubject('');
      setCustomSubtype('');
      await loadTickets();
      onTicketsUpdated?.();
      setActiveTab('my_tickets');
      setExpandedTicketId(created.id);
    } catch (err) {
      setErrorMsg(err.message || 'Could not create ticket.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle reviewer actions (Approve, Reject, Resolve, Add Note)
  const handlePerformAction = async () => {
    if (!actionTicketId || !actionType) return;
    setErrorMsg(null);

    if ((actionType === 'reject' || actionType === 'resolve') && !actionNote.trim()) {
      setErrorMsg(`A note is required to ${actionType} this ticket.`);
      return;
    }

    setIsActionLoading(true);
    try {
      if (actionType === 'approve') {
        await approveSupportTicket(actionTicketId, actionNote.trim());
      } else if (actionType === 'reject') {
        await rejectSupportTicket(actionTicketId, actionNote.trim());
      } else if (actionType === 'resolve') {
        await resolveSupportTicket(actionTicketId, actionNote.trim());
      } else if (actionType === 'note') {
        await addSupportTicketNote(actionTicketId, actionNote.trim());
      }

      setActionTicketId(null);
      setActionType(null);
      setActionNote('');
      await loadTickets();
      onTicketsUpdated?.();
    } catch (err) {
      setErrorMsg(err.message || `Failed to ${actionType} ticket.`);
    } finally {
      setIsActionLoading(false);
    }
  };

  // Filtered tickets
  const filteredTickets = useMemo(() => {
    return tickets.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (natureFilter !== 'all' && t.nature !== natureFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesNum = t.ticket_number?.toLowerCase().includes(q);
        const matchesSub = t.subject?.toLowerCase().includes(q);
        const matchesDesc = t.description?.toLowerCase().includes(q);
        const matchesType = t.issue_type?.toLowerCase().includes(q);
        const matchesName = t.raised_by_name?.toLowerCase().includes(q);
        if (!matchesNum && !matchesSub && !matchesDesc && !matchesType && !matchesName) return false;
      }
      return true;
    });
  }, [tickets, statusFilter, natureFilter, searchQuery]);

  // Statistics
  const stats = useMemo(() => {
    const pending = tickets.filter((t) => t.status === 'pending').length;
    const ongoing = tickets.filter((t) => t.status === 'ongoing').length;
    const resolved = tickets.filter((t) => t.status === 'resolved').length;
    const rejected = tickets.filter((t) => t.status === 'rejected').length;
    return { pending, ongoing, resolved, rejected, total: tickets.length };
  }, [tickets]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        animation: 'fadeIn 0.2s ease-out',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '920px',
          maxHeight: '90vh',
          backgroundColor: 'var(--bg-card, #FFFFFF)',
          borderRadius: 'var(--radius-lg, 16px)',
          border: '1px solid var(--border-color, #E2E8F0)',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: 'var(--text-primary, #0F172A)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid var(--border-color, #E2E8F0)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--bg-surface, #F8FAFC)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '10px',
                background: isReviewer ? 'rgba(245, 158, 11, 0.16)' : 'rgba(2, 132, 199, 0.16)',
                color: isReviewer ? '#f59e0b' : '#0284c7',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ticket size={22} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h3 style={{ margin: 0, fontSize: '1.18rem', fontWeight: 800 }}>
                  {isReviewer ? 'Raised Support Tickets' : 'Employee Support Tickets'}
                </h3>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: '10px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: isReviewer ? 'rgba(245, 158, 11, 0.16)' : 'rgba(99, 102, 241, 0.16)',
                    color: isReviewer ? '#f59e0b' : '#818cf8',
                  }}
                >
                  {isReviewer ? 'Reviewer Console' : 'Helpdesk'}
                </span>
              </div>
              <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--text-muted, #64748B)' }}>
                {isReviewer
                  ? 'Approve, reject, or resolve issues raised by floor staff with audited notes.'
                  : 'Raise operational blockers, past bill edits, equipment issues, or stock variances.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary"
            style={{
              padding: '6px',
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              border: 'none',
              cursor: 'pointer',
            }}
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Navigation Tabs */}
        {!isReviewer ? (
          <div
            style={{
              display: 'flex',
              gap: '6px',
              padding: '10px 24px 0',
              borderBottom: '1px solid var(--border-color, #E2E8F0)',
              background: 'var(--bg-surface, #F8FAFC)',
            }}
          >
            <button
              type="button"
              onClick={() => setActiveTab('create')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 18px',
                border: 'none',
                background: 'transparent',
                color: activeTab === 'create' ? 'var(--brand-primary, #c52224)' : 'var(--text-muted)',
                fontWeight: activeTab === 'create' ? 800 : 600,
                fontSize: '0.86rem',
                borderBottom: activeTab === 'create' ? '3px solid var(--brand-primary, #c52224)' : '3px solid transparent',
                cursor: 'pointer',
              }}
            >
              <Send size={15} />
              <span>Raise a Ticket</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('my_tickets')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 18px',
                border: 'none',
                background: 'transparent',
                color: activeTab === 'my_tickets' ? 'var(--brand-primary, #c52224)' : 'var(--text-muted)',
                fontWeight: activeTab === 'my_tickets' ? 800 : 600,
                fontSize: '0.86rem',
                borderBottom: activeTab === 'my_tickets' ? '3px solid var(--brand-primary, #c52224)' : '3px solid transparent',
                cursor: 'pointer',
              }}
            >
              <Clock size={15} />
              <span>My Tickets ({tickets.length})</span>
            </button>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 24px',
              borderBottom: '1px solid var(--border-color, #E2E8F0)',
              background: 'var(--bg-surface, #F8FAFC)',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            {/* Reviewer Status Pills */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: `All (${stats.total})` },
                { id: 'pending', label: `Pending (${stats.pending})`, color: '#d97706' },
                { id: 'ongoing', label: `On-going (${stats.ongoing})`, color: '#0284c7' },
                { id: 'resolved', label: `Resolved (${stats.resolved})`, color: '#059669' },
                { id: 'rejected', label: `Rejected (${stats.rejected})`, color: '#dc2626' },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStatusFilter(item.id)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 'var(--radius-pill, 20px)',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    border: '1px solid',
                    borderColor: statusFilter === item.id ? (item.color || 'var(--text-primary)') : 'var(--border-color, #CBD5E1)',
                    background: statusFilter === item.id ? (item.color ? `${item.color}20` : 'var(--bg-card)') : 'transparent',
                    color: statusFilter === item.id ? (item.color || 'var(--text-primary)') : 'var(--text-secondary, #475569)',
                    cursor: 'pointer',
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Search Input */}
            <div style={{ position: 'relative', width: '220px' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', top: '9px', color: 'var(--text-muted)' }} />
              <input
                type="text"
                placeholder="Search tickets / staff..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '6px 10px 6px 30px',
                  fontSize: '0.8rem',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color, #CBD5E1)',
                  background: 'var(--bg-card, #FFFFFF)',
                  color: 'var(--text-primary)',
                  outline: 'none',
                }}
              />
            </div>
          </div>
        )}

        {/* Feedback Messages */}
        {errorMsg && (
          <div
            style={{
              padding: '10px 20px',
              background: 'rgba(239, 68, 68, 0.12)',
              borderBottom: '1px solid rgba(239, 68, 68, 0.3)',
              color: '#dc2626',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertCircle size={16} />
            <span>{errorMsg}</span>
          </div>
        )}
        {successMsg && (
          <div
            style={{
              padding: '10px 20px',
              background: 'rgba(16, 185, 129, 0.12)',
              borderBottom: '1px solid rgba(16, 185, 129, 0.3)',
              color: '#059669',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <CheckCircle2 size={16} />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Modal Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          {/* TAB 1: CREATE TICKET FORM (FOR REGULAR EMPLOYEES) */}
          {activeTab === 'create' && !isReviewer && (
            <form onSubmit={handleCreateTicket} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {/* Nature Selector */}
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, marginBottom: '8px', color: 'var(--text-primary)' }}>
                  1. Nature of Ticket <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '10px' }}>
                  {TICKET_NATURES.map((nat) => {
                    const isSelected = selectedNature === nat.id;
                    const IconComp = nat.Icon;
                    return (
                      <div
                        key={nat.id}
                        onClick={() => handleNatureSelect(nat.id)}
                        style={{
                          padding: '12px 14px',
                          borderRadius: '10px',
                          border: isSelected ? `2px solid ${nat.color}` : '1px solid var(--border-color, #E2E8F0)',
                          background: isSelected ? nat.badgeBg : 'var(--bg-surface, #F8FAFC)',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        <div
                          style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: '8px',
                            background: isSelected ? nat.color : 'rgba(0,0,0,0.05)',
                            color: isSelected ? '#fff' : nat.color,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <IconComp size={16} />
                        </div>
                        <div style={{ fontSize: '0.82rem', fontWeight: isSelected ? 800 : 600 }}>
                          {nat.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Issue Type Selector */}
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, marginBottom: '8px', color: 'var(--text-primary)' }}>
                  2. Type of Issue <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {getNatureMeta(selectedNature).subtypes.map((sub) => {
                    const isSelected = selectedSubtype === sub;
                    return (
                      <button
                        key={sub}
                        type="button"
                        onClick={() => {
                          setSelectedSubtype(sub);
                          if (!sub.includes('Other')) setCustomSubtype('');
                        }}
                        style={{
                          padding: '7px 14px',
                          borderRadius: '8px',
                          fontSize: '0.78rem',
                          fontWeight: isSelected ? 700 : 500,
                          border: isSelected ? '1px solid var(--brand-primary, #c52224)' : '1px solid var(--border-color, #CBD5E1)',
                          background: isSelected ? 'rgba(197, 34, 36, 0.1)' : 'var(--bg-card, #FFFFFF)',
                          color: isSelected ? 'var(--brand-primary, #c52224)' : 'var(--text-primary)',
                          cursor: 'pointer',
                        }}
                      >
                        {sub}
                      </button>
                    );
                  })}
                </div>
                {(selectedSubtype === 'Other' || selectedSubtype.includes('Other')) && (
                  <div style={{ marginTop: '10px' }}>
                    <input
                      type="text"
                      placeholder="Specify custom issue type..."
                      value={customSubtype}
                      onChange={(e) => setCustomSubtype(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        borderRadius: '6px',
                        border: '1px solid var(--border-color, #CBD5E1)',
                        background: 'var(--bg-card, #FFFFFF)',
                        color: 'var(--text-primary)',
                        fontSize: '0.84rem',
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Subject (Optional) & Priority */}
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, marginBottom: '6px', color: 'var(--text-primary)' }}>
                    Subject / Bill # / Reference
                  </label>
                  <input
                    type="text"
                    placeholder={selectedNature === 'past_bill_edit' ? 'e.g. Bill #1042 / Inv-2026-08' : 'e.g. Register 2 Thermal Printer'}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--bg-card, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontSize: '0.84rem',
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, marginBottom: '6px', color: 'var(--text-primary)' }}>
                    Priority
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-color, #CBD5E1)',
                      background: 'var(--bg-card, #FFFFFF)',
                      color: 'var(--text-primary)',
                      fontSize: '0.84rem',
                    }}
                  >
                    <option value="low">Low (General)</option>
                    <option value="normal">Normal</option>
                    <option value="high">High (Urgent)</option>
                    <option value="urgent">Urgent (Blocker)</option>
                  </select>
                </div>
              </div>

              {/* Detailed Description */}
              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, marginBottom: '6px', color: 'var(--text-primary)' }}>
                  3. Description of Issue <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <textarea
                  rows={4}
                  placeholder={
                    selectedNature === 'past_bill_edit'
                      ? 'Describe what needs editing: e.g. "Customer paid via UPI ₹1,250 but bill was keyed as Cash. Please adjust tender mode."'
                      : 'Provide details on what happened, where, and what action is required...'
                  }
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'var(--bg-card, #FFFFFF)',
                    color: 'var(--text-primary)',
                    fontSize: '0.84rem',
                    resize: 'vertical',
                    fontFamily: 'inherit',
                  }}
                  required
                />
              </div>

              {/* Submit Button */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-secondary"
                  style={{ padding: '9px 18px', borderRadius: '8px', fontSize: '0.84rem', fontWeight: 600 }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="btn btn-primary"
                  style={{
                    padding: '9px 24px',
                    borderRadius: '8px',
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    background: 'var(--brand-primary, #c52224)',
                    color: '#fff',
                    border: 'none',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isSubmitting ? <Clock size={16} className="spin" /> : <Send size={16} />}
                  <span>{isSubmitting ? 'Submitting...' : 'Submit Ticket'}</span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 2: MY TICKETS (FOR EMPLOYEES) OR QUEUE (FOR REVIEWERS) */}
          {(activeTab === 'my_tickets' || isReviewer) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {loading ? (
                <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <Clock size={24} className="spin" style={{ margin: '0 auto 8px' }} />
                  <div>Loading tickets...</div>
                </div>
              ) : filteredTickets.length === 0 ? (
                <div
                  style={{
                    padding: '48px 24px',
                    textAlign: 'center',
                    borderRadius: '12px',
                    border: '1px dashed var(--border-color, #CBD5E1)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <Ticket size={36} style={{ margin: '0 auto 12px', opacity: 0.5 }} />
                  <h4 style={{ margin: '0 0 4px', fontSize: '1rem', color: 'var(--text-primary)' }}>No tickets found</h4>
                  <p style={{ margin: 0, fontSize: '0.82rem' }}>
                    {isReviewer
                      ? 'No support tickets match the selected status filter.'
                      : 'You haven’t raised any support tickets yet.'}
                  </p>
                </div>
              ) : (
                filteredTickets.map((tkt) => {
                  const natureMeta = getNatureMeta(tkt.nature);
                  const statusMeta = getStatusBadge(tkt.status);
                  const isExpanded = expandedTicketId === tkt.id;
                  const NatureIcon = natureMeta.Icon;

                  return (
                    <div
                      key={tkt.id}
                      style={{
                        borderRadius: '12px',
                        border: '1px solid var(--border-color, #E2E8F0)',
                        background: 'var(--bg-card, #FFFFFF)',
                        overflow: 'hidden',
                        transition: 'border-color 0.15s ease',
                      }}
                    >
                      {/* Ticket Row Header */}
                      <div
                        onClick={() => setExpandedTicketId(isExpanded ? null : tkt.id)}
                        style={{
                          padding: '14px 18px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '14px',
                          cursor: 'pointer',
                          background: isExpanded ? 'var(--bg-surface, #F8FAFC)' : 'transparent',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              width: '36px',
                              height: '36px',
                              borderRadius: '8px',
                              background: natureMeta.badgeBg,
                              color: natureMeta.color,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            <NatureIcon size={18} />
                          </div>

                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '0.84rem', fontWeight: 800, fontFamily: 'monospace' }}>
                                {tkt.ticket_number}
                              </span>
                              <span
                                style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: '6px',
                                  background: natureMeta.badgeBg,
                                  color: natureMeta.color,
                                }}
                              >
                                {tkt.nature_display}
                              </span>
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>•</span>
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                                {formatTicketDate(tkt.created_at)}
                              </span>
                              {isReviewer && (
                                <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                                  by <b>{tkt.raised_by_name}</b> ({tkt.raised_by_role})
                                </span>
                              )}
                            </div>

                            <div
                              style={{
                                fontSize: '0.88rem',
                                fontWeight: 700,
                                color: 'var(--text-primary)',
                                marginTop: '3px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {tkt.subject || tkt.issue_type}
                            </div>
                          </div>
                        </div>

                        {/* Status Badge & Chevron */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <span
                            style={{
                              padding: '4px 10px',
                              borderRadius: '12px',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              background: statusMeta.bg,
                              color: statusMeta.color,
                              border: `1px solid ${statusMeta.border}`,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {statusMeta.label}
                          </span>
                          {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </div>
                      </div>

                      {/* Expanded View */}
                      {isExpanded && (
                        <div
                          style={{
                            padding: '16px 20px',
                            borderTop: '1px solid var(--border-color, #E2E8F0)',
                            background: 'var(--bg-surface, #F8FAFC)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '14px',
                          }}
                        >
                          {/* Issue Type & Location Pills */}
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <span
                              style={{
                                padding: '4px 10px',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 600,
                                background: 'var(--bg-card, #FFFFFF)',
                                border: '1px solid var(--border-color, #CBD5E1)',
                              }}
                            >
                              <b>Issue:</b> {tkt.issue_type}
                            </span>
                            {tkt.store_name && (
                              <span
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: '6px',
                                  fontSize: '0.75rem',
                                  background: 'var(--bg-card, #FFFFFF)',
                                  border: '1px solid var(--border-color, #CBD5E1)',
                                }}
                              >
                                <b>Store:</b> {tkt.store_name}
                              </span>
                            )}
                            {tkt.section_name && (
                              <span
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: '6px',
                                  fontSize: '0.75rem',
                                  background: 'var(--bg-card, #FFFFFF)',
                                  border: '1px solid var(--border-color, #CBD5E1)',
                                }}
                              >
                                <b>Section:</b> {tkt.section_name}
                              </span>
                            )}
                            <span
                              style={{
                                padding: '4px 10px',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                background: 'var(--bg-card, #FFFFFF)',
                                border: '1px solid var(--border-color, #CBD5E1)',
                                textTransform: 'capitalize',
                              }}
                            >
                              <b>Priority:</b> {tkt.priority}
                            </span>
                          </div>

                          {/* Full Description */}
                          <div
                            style={{
                              padding: '12px 14px',
                              borderRadius: '8px',
                              background: 'var(--bg-card, #FFFFFF)',
                              border: '1px solid var(--border-color, #CBD5E1)',
                              fontSize: '0.84rem',
                              lineHeight: 1.5,
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '4px' }}>
                              Detailed Issue Description
                            </div>
                            {tkt.description}
                          </div>

                          {/* Review & Resolution Notes Callouts */}
                          {tkt.review_note && (
                            <div
                              style={{
                                padding: '10px 14px',
                                borderRadius: '8px',
                                background: tkt.status === 'rejected' ? 'rgba(239, 68, 68, 0.08)' : 'rgba(2, 132, 199, 0.08)',
                                border: `1px solid ${tkt.status === 'rejected' ? 'rgba(239, 68, 68, 0.25)' : 'rgba(2, 132, 199, 0.25)'}`,
                                fontSize: '0.8rem',
                              }}
                            >
                              <div style={{ fontWeight: 700, color: tkt.status === 'rejected' ? '#dc2626' : '#0284c7', marginBottom: '2px' }}>
                                {tkt.status === 'rejected' ? 'Rejection Reason' : 'Approval Review Note'} (by {tkt.reviewed_by_name || 'Reviewer'}):
                              </div>
                              <div>{tkt.review_note}</div>
                            </div>
                          )}

                          {tkt.resolution_note && (
                            <div
                              style={{
                                padding: '10px 14px',
                                borderRadius: '8px',
                                background: 'rgba(16, 185, 129, 0.08)',
                                border: '1px solid rgba(16, 185, 129, 0.25)',
                                fontSize: '0.8rem',
                              }}
                            >
                              <div style={{ fontWeight: 700, color: '#059669', marginBottom: '2px' }}>
                                Final Resolution Note (by {tkt.resolved_by_name || 'Admin'}):
                              </div>
                              <div>{tkt.resolution_note}</div>
                            </div>
                          )}

                          {/* Action Panel for Reviewers (Owner, Manager, Admin) */}
                          {isReviewer && (
                            <div
                              style={{
                                marginTop: '6px',
                                padding: '14px',
                                borderRadius: '8px',
                                background: 'var(--bg-card, #FFFFFF)',
                                border: '1px solid var(--border-color, #CBD5E1)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '10px',
                              }}
                            >
                              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                                Reviewer Actions
                              </div>

                              {/* If Pending: Approve or Reject */}
                              {tkt.status === 'pending' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                  <input
                                    type="text"
                                    placeholder="Enter approval note or rejection reason..."
                                    value={actionTicketId === tkt.id ? actionNote : ''}
                                    onChange={(e) => {
                                      setActionTicketId(tkt.id);
                                      setActionNote(e.target.value);
                                    }}
                                    style={{
                                      padding: '8px 12px',
                                      fontSize: '0.82rem',
                                      borderRadius: '6px',
                                      border: '1px solid var(--border-color, #CBD5E1)',
                                      background: 'var(--bg-surface, #F8FAFC)',
                                      color: 'var(--text-primary)',
                                    }}
                                  />
                                  <div style={{ display: 'flex', gap: '8px' }}>
                                    <button
                                      type="button"
                                      disabled={isActionLoading}
                                      onClick={() => {
                                        setActionTicketId(tkt.id);
                                        setActionType('approve');
                                        setTimeout(handlePerformAction, 50);
                                      }}
                                      style={{
                                        padding: '7px 16px',
                                        borderRadius: '6px',
                                        fontSize: '0.78rem',
                                        fontWeight: 700,
                                        background: '#0284c7',
                                        color: '#fff',
                                        border: 'none',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                      }}
                                    >
                                      <Check size={14} />
                                      <span>Approve (Move to On-going)</span>
                                    </button>

                                    <button
                                      type="button"
                                      disabled={isActionLoading}
                                      onClick={() => {
                                        if (!actionNote.trim()) {
                                          setErrorMsg('A rejection reason note is mandatory.');
                                          setActionTicketId(tkt.id);
                                          return;
                                        }
                                        setActionTicketId(tkt.id);
                                        setActionType('reject');
                                        setTimeout(handlePerformAction, 50);
                                      }}
                                      style={{
                                        padding: '7px 16px',
                                        borderRadius: '6px',
                                        fontSize: '0.78rem',
                                        fontWeight: 700,
                                        background: '#dc2626',
                                        color: '#fff',
                                        border: 'none',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                      }}
                                    >
                                      <X size={14} />
                                      <span>Reject Ticket</span>
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* If On-going: Add Note or Resolve */}
                              {tkt.status === 'ongoing' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#0284c7', fontSize: '0.78rem', fontWeight: 700 }}>
                                    <Clock size={14} />
                                    <span>This ticket is currently on-going and in progress.</span>
                                  </div>
                                  <textarea
                                    rows={2}
                                    placeholder="Enter progress update or final resolution details..."
                                    value={actionTicketId === tkt.id ? actionNote : ''}
                                    onChange={(e) => {
                                      setActionTicketId(tkt.id);
                                      setActionNote(e.target.value);
                                    }}
                                    style={{
                                      padding: '8px 12px',
                                      fontSize: '0.82rem',
                                      borderRadius: '6px',
                                      border: '1px solid var(--border-color, #CBD5E1)',
                                      background: 'var(--bg-surface, #F8FAFC)',
                                      color: 'var(--text-primary)',
                                      resize: 'none',
                                    }}
                                  />
                                  <div style={{ display: 'flex', gap: '8px' }}>
                                    <button
                                      type="button"
                                      disabled={isActionLoading}
                                      onClick={() => {
                                        if (!actionNote.trim()) {
                                          setErrorMsg('Please enter a note to append to the log.');
                                          setActionTicketId(tkt.id);
                                          return;
                                        }
                                        setActionTicketId(tkt.id);
                                        setActionType('note');
                                        setTimeout(handlePerformAction, 50);
                                      }}
                                      className="btn btn-secondary"
                                      style={{
                                        padding: '7px 14px',
                                        borderRadius: '6px',
                                        fontSize: '0.78rem',
                                        fontWeight: 700,
                                      }}
                                    >
                                      <MessageSquare size={13} />
                                      <span>Add Progress Note</span>
                                    </button>

                                    <button
                                      type="button"
                                      disabled={isActionLoading}
                                      onClick={() => {
                                        if (!actionNote.trim()) {
                                          setErrorMsg('A final resolution note is mandatory to resolve this ticket.');
                                          setActionTicketId(tkt.id);
                                          return;
                                        }
                                        setActionTicketId(tkt.id);
                                        setActionType('resolve');
                                        setTimeout(handlePerformAction, 50);
                                      }}
                                      style={{
                                        padding: '7px 16px',
                                        borderRadius: '6px',
                                        fontSize: '0.78rem',
                                        fontWeight: 700,
                                        background: '#059669',
                                        color: '#fff',
                                        border: 'none',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                      }}
                                    >
                                      <CheckCircle2 size={14} />
                                      <span>Mark as Resolved</span>
                                    </button>
                                  </div>
                                </div>
                              )}

                              {(tkt.status === 'resolved' || tkt.status === 'rejected') && (
                                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                                  This ticket is closed ({tkt.status_display}). No further actions required.
                                </div>
                              )}
                            </div>
                          )}

                          {/* Immutable Audit Log Timeline */}
                          {tkt.logs && tkt.logs.length > 0 && (
                            <div style={{ marginTop: '8px' }}>
                              <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>
                                Audit Log History
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                {tkt.logs.map((log) => (
                                  <div
                                    key={log.id}
                                    style={{
                                      padding: '8px 12px',
                                      borderRadius: '6px',
                                      background: 'var(--bg-card, #FFFFFF)',
                                      border: '1px solid var(--border-color, #E2E8F0)',
                                      fontSize: '0.76rem',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '2px',
                                    }}
                                  >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                                        {log.actor_name} ({log.actor_role || 'Staff'})
                                      </span>
                                      <span style={{ color: 'var(--text-muted)' }}>
                                        {formatTicketDate(log.created_at)}
                                      </span>
                                    </div>
                                    <div style={{ color: 'var(--text-secondary)' }}>
                                      {log.note || `Action: ${log.action}`}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
