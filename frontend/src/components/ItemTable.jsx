import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Barcode,
  Package,
  Layers,
  Printer,
  Edit,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Image as ImageIcon,
  MapPin,
  Trash2,
  Check,
  Edit3,
  X,
  Plus,
  Save,
  RotateCcw,
  ArrowUpDown,
  Filter,
  ChevronDown,
  FileSpreadsheet,
  TrendingUp,
  Ruler,
  Scale,
  FileText,
  Box,
  Truck,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Sparkles,
  Folder,
  FolderOpen,
  Lock,
  AlertOctagon,
  GripVertical,
  Loader2,
  Palette,
  Tag,
} from 'lucide-react';
import { updateItem, updateItemDesignVariant, deleteItem, bulkAIGenerateDescriptions } from '../api';
import { SkeletonInventoryRows } from './Skeleton';
import SubcategoryPickerPopover from './SubcategoryPickerPopover';
import SubcategoryViewerDropdown, { SubcategoriesBadgeList } from './SubcategoryViewerDropdown';
import BrokenItemModal from './BrokenItemModal';
import BulkEditModal, { BulkConfirmModal } from './BulkEditModal';
import AIGenerateLaunchModal from './AIGenerateLaunchModal';

// Helper to calculate volume and volumetric weight metrics
export const calculateVolumeMetrics = (length, width, height) => {
  const l = parseFloat(length);
  const w = parseFloat(width);
  const h = parseFloat(height);
  if (isNaN(l) || isNaN(w) || isNaN(h) || l <= 0 || w <= 0 || h <= 0) {
    return {
      hasDimensions: false,
      dimensionsStr: null,
      volumeCm3: null,
      volumeLiters: null,
      volumetricWeightKg: null,
    };
  }
  const vol = l * w * h;
  const volWt = vol / 5000;
  return {
    hasDimensions: true,
    dimensionsStr: `${l} × ${w} × ${h} cm`,
    volumeCm3: vol >= 1000 ? vol.toLocaleString(undefined, { maximumFractionDigits: 1 }) : vol.toFixed(1),
    volumeLiters: (vol / 1000).toFixed(2),
    volumetricWeightKg: volWt.toFixed(3),
  };
};

export default function ItemTable({
  items = [],
  loading = false,
  categories = [],
  subcategories = [],
  suppliers = [],
  sections = [],
  currentUser,
  isSectionRestricted: propIsSectionRestricted,
  searchQuery,
  onSearchChange,
  selectedCategory,
  onCategoryChange,
  selectedSubcategories = [],
  onSubcategoriesChange,
  selectedSubcategory,
  onSubcategoryChange,
  selectedSupplier = '',
  onSupplierChange,
  hasNoSupplierFilter = false,
  onHasNoSupplierFilterChange,
  selectedSection = '',
  onSectionChange,
  hasNoSectionFilter = false,
  onHasNoSectionFilterChange,
  selectedStockStatus,
  onStockStatusChange,
  minStockFilter = '',
  onMinStockFilterChange,
  maxStockFilter = '',
  onMaxStockFilterChange,
  needsBarcodeFilter = '',
  onNeedsBarcodeFilterChange,
  hasImageFilter = '',
  onHasImageFilterChange,
  hasSubcategoryFilterState = '',
  onHasSubcategoryFilterStateChange,
  hasWeightFilterState = '',
  onHasWeightFilterStateChange,
  hasVolumeFilterState = '',
  onHasVolumeFilterStateChange,
  hsnCodes = [],
  selectedHsnCode = '',
  onHsnCodeChange,
  hasHsnFilterState = '',
  onHasHsnFilterStateChange,
  hasVariantsFilterState = '',
  onHasVariantsFilterStateChange,
  // Backward compatibility fallbacks
  hasNoImageFilter = false,
  onHasNoImageFilterChange,
  hasNoSubcategoryFilter = false,
  onHasNoSubcategoryFilterChange,
  hasNoWeightFilter = false,
  onHasNoWeightFilterChange,
  hasNoVolumeFilter = false,
  onHasNoVolumeFilterChange,
  hasNoHsnFilter = false,
  onHasNoHsnFilterChange,
  onViewItem,
  onEditItem,
  onPrintBarcode,
  onOpenImageModal,
  onQuickAdjust,
  onOpenExportCsv,
  isExportCsvLoading = false,
  exportCsvProgress = 0,
  onItemsChanged,
  onStartAIDescriptionJob,
  // Server-side pagination & sorting props
  serverPagination = false,
  serverPage = 1,
  serverPageSize = 25,
  serverTotalCount = 0,
  serverTotalPages = 1,
  onPageChange: propOnPageChange,
  onPageSizeChange: propOnPageSizeChange,
  sortBy: propSortBy,
  onSortByChange: propOnSortByChange,
}) {
  const isSectionRestricted = Boolean(
    propIsSectionRestricted ?? (
      !currentUser?.is_owner &&
      !currentUser?.role_details?.is_owner &&
      (currentUser?.effective_inventory_scope === 'assigned_section' ||
        currentUser?.role_details?.inventory_scope === 'assigned_section' ||
        currentUser?.inventory_scope === 'assigned_section') &&
      currentUser?.section
    )
  );

  // Inline Edit Mode State
  const [isEditMode, setIsEditMode] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState([]);
  const [dirtyItemIds, setDirtyItemIds] = useState(() => new Set());
  const [hoveredItemId, setHoveredItemId] = useState(null);
  const [editBuffer, setEditBuffer] = useState({}); // { [itemId]: { name, cost_price, selling_price, mrp, location_section, expiry_date, weight, subcategory_ids } }
  const [savingEdits, setSavingEdits] = useState(false);
  const [deletingBulk, setDeletingBulk] = useState(false);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [isAiLaunchModalOpen, setIsAiLaunchModalOpen] = useState(false);
  const [aiLaunchTargetItems, setAiLaunchTargetItems] = useState([]);
  const [isBulkEditModalOpen, setIsBulkEditModalOpen] = useState(false);
  const [bulkEditConfirmData, setBulkEditConfirmData] = useState(null); // { changes, count, targetIds }
  const [dealPriceConfirmBatch, setDealPriceConfirmBatch] = useState(null); // items with active deal whose prices were modified
  const [subcatPickerAnchor, setSubcatPickerAnchor] = useState(null); // { itemId, anchorRect }
  const [activeSubcatViewer, setActiveSubcatViewer] = useState(null); // { itemId, itemName, anchorEl, anchorRect, primarySubcat, allSubcategories }
  const [internalSortBy, setInternalSortBy] = useState('');
  const sortBy = propSortBy !== undefined ? propSortBy : internalSortBy;
  const setSortBy = propOnSortByChange || setInternalSortBy;
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState(false);
  const [isSubcatFilterOpen, setIsSubcatFilterOpen] = useState(false);
  const [subcatFilterQuery, setSubcatFilterQuery] = useState('');
  const subcatFilterDropdownRef = useRef(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [aiErrorDialogMessage, setAiErrorDialogMessage] = useState(null);

  // Toggle subcategories viewer dropdown popover
  const handleToggleSubcatViewer = (itemId, itemName, anchorEl, primSub, allSubs) => {
    if (activeSubcatViewer?.itemId === itemId) {
      setActiveSubcatViewer(null);
    } else {
      setActiveSubcatViewer({
        itemId,
        itemName,
        anchorEl,
        anchorRect: anchorEl.getBoundingClientRect(),
        primarySubcat: primSub,
        allSubcategories: allSubs,
      });
    }
  };

  // Image Lightbox Modal State for Inventory Table
  const [lightboxImage, setLightboxImage] = useState(null); // { src, name, uid }
  const [brokenItemTarget, setBrokenItemTarget] = useState(null);

  // Per-item active image index for zero-lag carousel in inventory table
  const [activeImageIndexByItem, setActiveImageIndexByItem] = useState({});
  const [hoveredCarouselItemId, setHoveredCarouselItemId] = useState(null);

  // Barcode Scanner Timing & Buffer Refs for Inventory View
  const barcodeScanBufferRef = useRef('');
  const lastScanKeyTimeRef = useRef(0);
  const lastScanProcessedRef = useRef({ code: '', time: 0 });

  // Variant Family folder/tree expansion state & active variant per group
  const [expandedVariantGroups, setExpandedVariantGroups] = useState({});
  const [activeVariantIdByGroup, setActiveVariantIdByGroup] = useState({});
  // Exclusive Design Variant selection per item in Edit Mode ({ [itemId]: '' | variantId })
  const [activeDesignVariantByItem, setActiveDesignVariantByItem] = useState({});

  const searchInputRef = useRef(null);

  // Automatic Smooth Image Carousel (every 2 seconds, paused when hovering over product thumbnail)
  useEffect(() => {
    // Only run timer if there is at least one item with multiple images
    const multiImageItems = (items || []).filter(
      (it) => (Array.isArray(it.images) && it.images.length > 1) || (it.has_variants && it.design_variants?.length > 1)
    );
    if (multiImageItems.length === 0) return;

    const timer = setInterval(() => {
      setActiveImageIndexByItem((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const it of multiImageItems) {
          // Pause rotation for the item currently being hovered by staff
          if (hoveredCarouselItemId === it.id) continue;

          const total = it.images?.length || 1;
          if (total > 1) {
            const current = next[it.id] || 0;
            next[it.id] = (current + 1) % total;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 2000);

    return () => clearInterval(timer);
  }, [items, hoveredCarouselItemId]);

  // Keyboard shortcut (Escape to close Lightbox modal) & Barcode Scanner Detection
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && lightboxImage) {
        setLightboxImage(null);
        return;
      }

      const activeEl = document.activeElement;
      const isSearchInput = activeEl === searchInputRef.current;
      const isOtherInputFocused = activeEl && !isSearchInput && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable);
      
      // Do not intercept if user is typing in other inputs (e.g. inline cell editors, category inputs)
      if (isOtherInputFocused) {
        return;
      }

      const now = Date.now();
      const diff = now - lastScanKeyTimeRef.current;
      lastScanKeyTimeRef.current = now;

      // Handle barcode scanner terminator (Enter or Tab)
      if (e.key === 'Enter' || e.key === 'Tab') {
        const buffer = barcodeScanBufferRef.current.trim();
        // Hardware scanners burst characters with rapid keystrokes (<300ms)
        if (buffer.length >= 2 && diff < 300) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') {
            e.stopImmediatePropagation();
          }
          barcodeScanBufferRef.current = '';
          // Normalize barcode (strip AIM symbology headers like ]C1, ]e0)
          const cleaned = buffer.replace(/^\][A-Za-z0-9]{2}/, '').trim().toLowerCase();

          // Debounce & Rate Limit: ignore duplicate scans within 800ms, rate-limit to 200ms
          if (
            lastScanProcessedRef.current.code === cleaned &&
            now - lastScanProcessedRef.current.time < 800
          ) {
            return;
          }
          if (now - lastScanProcessedRef.current.time < 200) {
            return;
          }
          lastScanProcessedRef.current = { code: cleaned, time: now };

          if (onSearchChange) {
            onSearchChange(cleaned);
          }
          return;
        }
        barcodeScanBufferRef.current = '';
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (diff > 200) {
          barcodeScanBufferRef.current = e.key;
        } else {
          barcodeScanBufferRef.current += e.key;
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [lightboxImage, onSearchChange]);

  // Normalize selected subcategory IDs
  const activeSubcatIds = useMemo(() => {
    if (Array.isArray(selectedSubcategories) && selectedSubcategories.length > 0) {
      return selectedSubcategories.map(String);
    }
    if (selectedSubcategory) {
      return String(selectedSubcategory).split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [];
  }, [selectedSubcategories, selectedSubcategory]);

  // Multi-select subcategory filter dropdown coords & ref
  const [subcatCoords, setSubcatCoords] = useState({ top: 0, left: 0 });
  const subcatMenuRef = useRef(null);

  const updateSubcatCoords = () => {
    if (subcatFilterDropdownRef.current) {
      const rect = subcatFilterDropdownRef.current.getBoundingClientRect();
      const popoverWidth = 280;
      let left = rect.left;
      if (left + popoverWidth > window.innerWidth - 12) {
        left = window.innerWidth - popoverWidth - 12;
      }
      if (left < 12) left = 12;
      setSubcatCoords({ top: rect.bottom + 6, left });
    }
  };

  // Click outside to close multi-select subcategory filter dropdown
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        subcatFilterDropdownRef.current &&
        !subcatFilterDropdownRef.current.contains(event.target) &&
        subcatMenuRef.current &&
        !subcatMenuRef.current.contains(event.target)
      ) {
        setIsSubcatFilterOpen(false);
      }
    };
    if (isSubcatFilterOpen) {
      updateSubcatCoords();
      document.addEventListener('mousedown', handleClickOutside);
      window.addEventListener('resize', updateSubcatCoords);
      window.addEventListener('scroll', updateSubcatCoords, true);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('resize', updateSubcatCoords);
      window.removeEventListener('scroll', updateSubcatCoords, true);
    };
  }, [isSubcatFilterOpen]);

  // Custom Stock Level Range Filter Popover state
  const [isStockPopoverOpen, setIsStockPopoverOpen] = useState(false);
  const stockPopoverRef = useRef(null);
  const [stockCoords, setStockCoords] = useState({ top: 0, left: 0 });
  const stockMenuRef = useRef(null);

  const updateStockCoords = () => {
    if (stockPopoverRef.current) {
      const rect = stockPopoverRef.current.getBoundingClientRect();
      const popoverWidth = 270;
      let left = rect.left;
      if (left + popoverWidth > window.innerWidth - 12) {
        left = window.innerWidth - popoverWidth - 12;
      }
      if (left < 12) left = 12;
      setStockCoords({ top: rect.bottom + 6, left });
    }
  };

  // Click outside to close custom stock popover
  useEffect(() => {
    const handleClickOutsideStock = (event) => {
      if (
        stockPopoverRef.current &&
        !stockPopoverRef.current.contains(event.target) &&
        stockMenuRef.current &&
        !stockMenuRef.current.contains(event.target)
      ) {
        setIsStockPopoverOpen(false);
      }
    };
    if (isStockPopoverOpen) {
      updateStockCoords();
      document.addEventListener('mousedown', handleClickOutsideStock);
      window.addEventListener('resize', updateStockCoords);
      window.addEventListener('scroll', updateStockCoords, true);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutsideStock);
      window.removeEventListener('resize', updateStockCoords);
      window.removeEventListener('scroll', updateStockCoords, true);
    };
  }, [isStockPopoverOpen]);

  const toggleSubcatFilterItem = (id) => {
    const idStr = String(id);
    let next;
    if (activeSubcatIds.includes(idStr)) {
      next = activeSubcatIds.filter((x) => x !== idStr);
    } else {
      next = [...activeSubcatIds, idStr];
    }
    if (onSubcategoriesChange) {
      onSubcategoriesChange(next);
    } else if (onSubcategoryChange) {
      onSubcategoryChange(next.join(','));
    }
  };

  const handleSelectAllSubcats = () => {
    const all = subcategories.map((s) => String(s.id));
    if (onSubcategoriesChange) {
      onSubcategoriesChange(all);
    } else if (onSubcategoryChange) {
      onSubcategoryChange(all.join(','));
    }
  };

  const handleClearAllSubcats = () => {
    if (onSubcategoriesChange) {
      onSubcategoriesChange([]);
    } else if (onSubcategoryChange) {
      onSubcategoryChange('');
    }
  };

  const filteredFilterSubcats = useMemo(() => {
    if (!subcatFilterQuery.trim()) return subcategories;
    const q = subcatFilterQuery.toLowerCase().trim();
    return subcategories.filter(
      (s) =>
        (s.name && s.name.toLowerCase().includes(q)) ||
        (s.category_name && s.category_name.toLowerCase().includes(q))
    );
  }, [subcategories, subcatFilterQuery]);

  // Pagination State (supports serverPagination mode or internal fallback)
  const [internalPageSize, setInternalPageSize] = useState(() => {
    const saved = localStorage.getItem('wondersale_inventory_page_size');
    return saved ? parseInt(saved, 10) || 25 : 25;
  });
  const [internalCurrentPage, setInternalCurrentPage] = useState(1);

  const pageSize = serverPagination ? serverPageSize : internalPageSize;
  const currentPage = serverPagination ? serverPage : internalCurrentPage;

  const handlePageChange = (newPage) => {
    if (serverPagination && propOnPageChange) {
      propOnPageChange(newPage);
    } else {
      setInternalCurrentPage(newPage);
    }
  };

  const handlePageSizeChange = (newSize) => {
    const sizeNum = parseInt(newSize, 10) || 25;
    localStorage.setItem('wondersale_inventory_page_size', String(sizeNum));
    if (serverPagination && propOnPageSizeChange) {
      propOnPageSizeChange(sizeNum);
    } else {
      setInternalPageSize(sizeNum);
      setInternalCurrentPage(1);
    }
  };

  // Draggable Floating Action Toolbar State (Smooth Horizontal Snapping)
  const [dockSide, setDockSide] = useState(() => {
    try {
      return localStorage.getItem('wondersale_edit_bar_dock_side') || 'right';
    } catch (e) {
      return 'right';
    }
  });
  const floatingBarRef = useRef(null);
  const dragInfoRef = useRef({ isDown: false, startX: 0, initialLeft: 0, moved: false, pointerId: null, targetElement: null });
  const justDraggedRef = useRef(false);

  // Synchronously reset transform when dock side updates in React DOM to prevent any frame glitch
  useLayoutEffect(() => {
    if (floatingBarRef.current) {
      floatingBarRef.current.style.transition = 'none';
      floatingBarRef.current.style.transform = 'translate3d(0, 0, 0)';
    }
  }, [dockSide]);

  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const bar = floatingBarRef.current;
    if (!bar) return;

    const rect = bar.getBoundingClientRect();
    dragInfoRef.current = {
      isDown: true,
      startX: e.clientX,
      initialLeft: rect.left,
      moved: false,
      pointerId: e.pointerId,
      targetElement: e.currentTarget,
    };
    bar.style.transition = 'none';
  };

  const handlePointerMove = (e) => {
    if (!dragInfoRef.current.isDown) return;
    const bar = floatingBarRef.current;
    if (!bar) return;

    const dx = e.clientX - dragInfoRef.current.startX;
    // Require at least 6px of movement to qualify as a drag gesture
    if (Math.abs(dx) > 6 || dragInfoRef.current.moved) {
      if (!dragInfoRef.current.moved) {
        dragInfoRef.current.moved = true;
        try {
          if (dragInfoRef.current.targetElement && dragInfoRef.current.pointerId !== null) {
            dragInfoRef.current.targetElement.setPointerCapture(dragInfoRef.current.pointerId);
          }
        } catch (err) {}
      }
      bar.style.transform = `translate3d(${dx}px, 0, 0)`;
    }
  };

  const handlePointerUp = (e) => {
    if (!dragInfoRef.current.isDown) return;
    const bar = floatingBarRef.current;
    const hadMoved = dragInfoRef.current.moved;
    const pointerId = dragInfoRef.current.pointerId;
    const targetElement = dragInfoRef.current.targetElement;
    dragInfoRef.current.isDown = false;

    try {
      if (pointerId !== null && targetElement) {
        targetElement.releasePointerCapture(pointerId);
      }
    } catch (err) {}

    if (bar) {
      if (hadMoved) {
        const rect = bar.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const newDock = centerX < window.innerWidth / 2 ? 'left' : 'right';

        if (newDock === dockSide) {
          // Snap cleanly back to current side
          bar.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
          bar.style.transform = 'translate3d(0, 0, 0)';
          setTimeout(() => {
            justDraggedRef.current = false;
          }, 220);
        } else {
          // Animate smoothly to the opposite edge
          const targetX = newDock === 'left'
            ? 24 - dragInfoRef.current.initialLeft
            : (window.innerWidth - 24 - rect.width) - dragInfoRef.current.initialLeft;

          bar.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
          bar.style.transform = `translate3d(${targetX}px, 0, 0)`;

          setTimeout(() => {
            setDockSide(newDock);
            try {
              localStorage.setItem('wondersale_edit_bar_dock_side', newDock);
            } catch (err) {}
            setTimeout(() => {
              justDraggedRef.current = false;
            }, 60);
          }, 220);
        }

        justDraggedRef.current = true;
      } else {
        bar.style.transition = 'transform 0.15s ease';
        bar.style.transform = 'translate3d(0, 0, 0)';
        justDraggedRef.current = false;
      }
    }
  };

  // Map of all known items (top-level + nested sibling variants) for Edit Mode switching & saving
  const allKnownItemsById = useMemo(() => {
    const map = new Map();
    (items || []).forEach((it) => {
      map.set(it.id, it);
      if (Array.isArray(it.sibling_variants)) {
        it.sibling_variants.forEach((sv) => {
          if (!map.has(sv.id)) {
            map.set(sv.id, { ...it, ...sv });
          }
        });
      }
    });
    return map;
  }, [items]);

  const buildInitialEditRow = (item) => ({
    name: item.name || '',
    cost_price: item.cost_price || '',
    selling_price: item.selling_price || '',
    mrp: item.mrp !== null && item.mrp !== undefined ? item.mrp : '',
    section_id: isSectionRestricted && currentUser?.section ? String(currentUser.section) : (item.section ? (typeof item.section === 'object' ? item.section.id : item.section) : (item.section_details?.id || '')),
    expiry_date: item.expiry_date || '',
    weight: item.weight || '',
    length: item.length !== null && item.length !== undefined ? item.length : '',
    width: item.width !== null && item.width !== undefined ? item.width : '',
    height: item.height !== null && item.height !== undefined ? item.height : '',
    description: item.description || '',
    supplier_id: item.supplier ? (typeof item.supplier === 'object' ? item.supplier.id : item.supplier) : '',
    hsn_code_id: item.hsn_code ? (typeof item.hsn_code === 'object' ? item.hsn_code.id : item.hsn_code) : (item.hsn_code_id || ''),
    subcategory_ids: (item.subcategories || []).map((sc) => sc.id || sc),
    primary_subcategory_id:
      item.primary_subcategory?.id ||
      item.primary_subcategory_id ||
      (item.subcategories?.[0]?.id || item.subcategories?.[0] || null),
    design_variants: (item.design_variants || []).map((v) => ({
      id: v.id,
      name: v.name || '',
      quantity: v.quantity ?? 0,
      image_id: v.image_id ?? v.image ?? null,
      image_url: v.image_url || null,
    })),
  });

  // Synchronize initial editBuffer when items change or edit mode opens
  useEffect(() => {
    if (isEditMode) {
      const initial = {};
      allKnownItemsById.forEach((item, id) => {
        initial[id] = buildInitialEditRow(item);
      });
      setEditBuffer(initial);
    } else {
      setSelectedItemIds([]);
      setDirtyItemIds(new Set());
      setEditBuffer({});
      setActiveDesignVariantByItem({});
      setSubcatPickerAnchor(null);
    }
  }, [isEditMode, allKnownItemsById]);

  // Effective filter values (bridge between tri-state props and legacy boolean props)
  const effectiveImageFilter = hasImageFilter || (hasNoImageFilter ? 'no_image' : '');
  const effectiveSubcatFilter = hasSubcategoryFilterState || (hasNoSubcategoryFilter ? 'no_subcat' : '');
  const effectiveWeightFilter = hasWeightFilterState || (hasNoWeightFilter ? 'no_weight' : '');
  const effectiveVolumeFilter = hasVolumeFilterState || (hasNoVolumeFilter ? 'no_volume' : '');
  const effectiveHsnFilter = hasHsnFilterState || (hasNoHsnFilter ? 'no_hsn' : '');
  const effectiveVariantsFilter = hasVariantsFilterState || '';
  const effectiveBarcodeFilter = typeof needsBarcodeFilter === 'boolean'
    ? (needsBarcodeFilter ? 'needs_barcode' : '')
    : (needsBarcodeFilter || '');

  // Reset to page 1 whenever search, filters, or sorting change
  useEffect(() => {
    handlePageChange(1);
  }, [
    searchQuery,
    activeSubcatIds,
    selectedSupplier,
    hasNoSupplierFilter,
    selectedSection,
    hasNoSectionFilter,
    selectedStockStatus,
    minStockFilter,
    maxStockFilter,
    effectiveImageFilter,
    effectiveSubcatFilter,
    effectiveBarcodeFilter,
    effectiveWeightFilter,
    effectiveVolumeFilter,
    selectedHsnCode,
    effectiveHsnFilter,
    effectiveVariantsFilter,
    sortBy,
  ]);

  // Count active filters
  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (activeSubcatIds.length > 0) count += 1;
    if (selectedSupplier) count += 1;
    if (hasNoSupplierFilter) count += 1;
    if (selectedSection) count += 1;
    if (hasNoSectionFilter) count += 1;
    if (selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') count += 1;
    if (effectiveImageFilter) count += 1;
    if (effectiveSubcatFilter) count += 1;
    if (effectiveBarcodeFilter) count += 1;
    if (effectiveWeightFilter) count += 1;
    if (effectiveVolumeFilter) count += 1;
    if (selectedHsnCode) count += 1;
    if (effectiveHsnFilter) count += 1;
    if (effectiveVariantsFilter) count += 1;
    return count;
  }, [
    activeSubcatIds,
    selectedSupplier,
    hasNoSupplierFilter,
    selectedSection,
    hasNoSectionFilter,
    selectedStockStatus,
    minStockFilter,
    maxStockFilter,
    effectiveImageFilter,
    effectiveSubcatFilter,
    effectiveBarcodeFilter,
    effectiveWeightFilter,
    effectiveVolumeFilter,
    selectedHsnCode,
    effectiveHsnFilter,
    effectiveVariantsFilter,
  ]);

  const handleResetFilters = () => {
    onSubcategoriesChange && onSubcategoriesChange([]);
    onSubcategoryChange && onSubcategoryChange('');
    onSupplierChange && onSupplierChange('');
    onHasNoSupplierFilterChange && onHasNoSupplierFilterChange(false);
    if (!isSectionRestricted) {
      onSectionChange && onSectionChange('');
      onHasNoSectionFilterChange && onHasNoSectionFilterChange(false);
    }
    onStockStatusChange && onStockStatusChange('');
    onMinStockFilterChange && onMinStockFilterChange('');
    onMaxStockFilterChange && onMaxStockFilterChange('');
    if (onHasImageFilterChange) onHasImageFilterChange('');
    if (onHasNoImageFilterChange) onHasNoImageFilterChange(false);
    if (onHasSubcategoryFilterStateChange) onHasSubcategoryFilterStateChange('');
    if (onHasNoSubcategoryFilterChange) onHasNoSubcategoryFilterChange(false);
    if (onNeedsBarcodeFilterChange) onNeedsBarcodeFilterChange('');
    if (onHasWeightFilterStateChange) onHasWeightFilterStateChange('');
    if (onHasNoWeightFilterChange) onHasNoWeightFilterChange(false);
    if (onHasVolumeFilterStateChange) onHasVolumeFilterStateChange('');
    if (onHasNoVolumeFilterChange) onHasNoVolumeFilterChange(false);
    if (onHsnCodeChange) onHsnCodeChange('');
    if (onHasHsnFilterStateChange) onHasHsnFilterStateChange('');
    if (onHasNoHsnFilterChange) onHasNoHsnFilterChange(false);
    if (onHasVariantsFilterStateChange) onHasVariantsFilterStateChange('');
  };

  // Sort items and apply client-side filter fallbacks
  const sortedItems = useMemo(() => {
    let list = [...items];

    // If serverPagination is active, the backend already executed all active filters and pagination!
    if (serverPagination) {
      return list;
    }

    if (effectiveImageFilter === 'no_image') {
      list = list.filter((item) => !item.primary_image_url && (!item.images || item.images.length === 0));
    } else if (effectiveImageFilter === 'has_image') {
      list = list.filter((item) => Boolean(item.primary_image_url) || (item.images && item.images.length > 0));
    }

    if (effectiveSubcatFilter === 'no_subcat') {
      list = list.filter((item) => !item.subcategories || item.subcategories.length === 0);
    } else if (effectiveSubcatFilter === 'has_subcat') {
      list = list.filter((item) => item.subcategories && item.subcategories.length > 0);
    }

    if (hasNoSupplierFilter) {
      list = list.filter((item) => !item.supplier && !item.supplier_name);
    }
    if (selectedSupplier) {
      list = list.filter((item) => {
        const sId = item.supplier ? (typeof item.supplier === 'object' ? item.supplier.id : item.supplier) : null;
        return String(sId) === String(selectedSupplier);
      });
    }
    if (isSectionRestricted && currentUser?.section) {
      list = list.filter((item) => {
        const secId = item.section ? (typeof item.section === 'object' ? item.section.id : item.section) : null;
        return String(secId) === String(currentUser.section);
      });
    } else {
      if (hasNoSectionFilter) {
        list = list.filter((item) => !item.section && !item.section_name);
      }
      if (selectedSection) {
        list = list.filter((item) => {
          const secId = item.section ? (typeof item.section === 'object' ? item.section.id : item.section) : null;
          return String(secId) === String(selectedSection);
        });
      }
    }
    if (activeSubcatIds.length > 0) {
      list = list.filter((item) =>
        (item.subcategories || []).some((sc) => activeSubcatIds.includes(String(sc.id || sc)))
      );
    }

    if (selectedStockStatus === 'out') {
      list = list.filter((item) => (parseInt(item.quantity) || 0) <= 0);
    } else if (selectedStockStatus === 'low') {
      list = list.filter((item) => (parseInt(item.quantity) || 0) > 0 && (parseInt(item.quantity) || 0) <= 5);
    } else if (selectedStockStatus === 'in_stock') {
      list = list.filter((item) => (parseInt(item.quantity) || 0) > 0);
    }

    if (minStockFilter !== '') {
      const minVal = parseInt(minStockFilter, 10);
      if (!isNaN(minVal)) {
        list = list.filter((item) => (parseInt(item.quantity) || 0) >= minVal);
      }
    }
    if (maxStockFilter !== '') {
      const maxVal = parseInt(maxStockFilter, 10);
      if (!isNaN(maxVal)) {
        list = list.filter((item) => (parseInt(item.quantity) || 0) <= maxVal);
      }
    }

    if (effectiveBarcodeFilter === 'needs_barcode') {
      list = list.filter((item) => Boolean(item.needs_new_barcode_printed));
    } else if (effectiveBarcodeFilter === 'barcode_printed') {
      list = list.filter((item) => !item.needs_new_barcode_printed);
    }

    if (effectiveWeightFilter === 'no_weight') {
      list = list.filter(
        (item) => item.weight === null || item.weight === undefined || item.weight === '' || parseFloat(item.weight) <= 0 || isNaN(parseFloat(item.weight))
      );
    } else if (effectiveWeightFilter === 'has_weight') {
      list = list.filter(
        (item) => item.weight !== null && item.weight !== undefined && item.weight !== '' && parseFloat(item.weight) > 0
      );
    }

    if (effectiveVolumeFilter === 'no_volume') {
      list = list.filter(
        (item) => !item.length || !item.width || !item.height || parseFloat(item.length) <= 0 || parseFloat(item.width) <= 0 || parseFloat(item.height) <= 0
      );
    } else if (effectiveVolumeFilter === 'has_volume') {
      list = list.filter(
        (item) => item.length && item.width && item.height && parseFloat(item.length) > 0 && parseFloat(item.width) > 0 && parseFloat(item.height) > 0
      );
    }

    if (selectedHsnCode) {
      list = list.filter((item) => {
        const hId = item.hsn_code ? (typeof item.hsn_code === 'object' ? item.hsn_code.id : item.hsn_code) : item.hsn_code_id;
        return String(hId) === String(selectedHsnCode);
      });
    }

    if (effectiveHsnFilter === 'no_hsn') {
      list = list.filter((item) => !item.hsn_code && !item.hsn_code_id);
    } else if (effectiveHsnFilter === 'has_hsn') {
      list = list.filter((item) => Boolean(item.hsn_code || item.hsn_code_id));
    }

    if (effectiveVariantsFilter === 'no_variants') {
      list = list.filter((item) => !item.has_variants);
    } else if (effectiveVariantsFilter === 'has_variants') {
      list = list.filter((item) => Boolean(item.has_variants));
    }

    // ── Variant Family Grouping: Show only ONE active variant per product family ──
    const allVariantsByGroup = {};
    items.forEach((it) => {
      if (it.variant_group_id) {
        if (!allVariantsByGroup[it.variant_group_id]) allVariantsByGroup[it.variant_group_id] = [];
        allVariantsByGroup[it.variant_group_id].push(it);
      }
    });

    const seenVariantGroups = new Set();
    const groupedList = [];

    for (const item of list) {
      if (!item.variant_group_id) {
        groupedList.push(item);
        continue;
      }

      if (seenVariantGroups.has(item.variant_group_id)) {
        continue; // Sibling already represented by active variant
      }
      seenVariantGroups.add(item.variant_group_id);

      // Collect all siblings in the family
      let familyItems = [...(allVariantsByGroup[item.variant_group_id] || [item])];
      if (item.sibling_variants && item.sibling_variants.length > familyItems.length) {
        const existingIds = new Set(familyItems.map((f) => f.id));
        item.sibling_variants.forEach((sv) => {
          if (!existingIds.has(sv.id)) {
            familyItems.push({
              ...item,
              id: sv.id,
              uid: sv.uid,
              name: sv.name,
              variant_name: sv.variant_name,
              quantity: sv.quantity,
              cost_price: sv.cost_price,
              selling_price: sv.selling_price,
              mrp: sv.mrp,
              effective_mrp: sv.effective_mrp || sv.mrp || sv.selling_price,
              expiry_date: sv.expiry_date,
              weight: sv.weight,
              length: sv.length,
              width: sv.width,
              height: sv.height,
              location_section: sv.location_section,
              supplier_name: sv.supplier_name,
              description: sv.description,
              needs_new_barcode_printed: sv.needs_new_barcode_printed,
              subcategories: sv.subcategories || item.subcategories,
              is_master_variant: sv.is_master_variant,
              primary_image_url: sv.primary_image_url || item.primary_image_url,
            });
          }
        });
      }

      // Sort family items: master first, then by id
      familyItems.sort((a, b) => (b.is_master_variant ? 1 : 0) - (a.is_master_variant ? 1 : 0) || a.id - b.id);

      // Determine active representative variant: user selected > master variant > first item
      const chosenActiveId = activeVariantIdByGroup[item.variant_group_id];
      const activeVariant = familyItems.find((f) => f.id === chosenActiveId)
        || familyItems.find((f) => f.is_master_variant)
        || familyItems[0]
        || item;

      // Attach group metadata to the representative item
      const repItem = {
        ...activeVariant,
        _isVariantGroupParent: familyItems.length > 1,
        _variantGroupId: item.variant_group_id,
        _groupItems: familyItems,
      };

      groupedList.push(repItem);
    }

    list = groupedList;

    if (!sortBy) return list;
    if (sortBy === 'name_asc') {
      return list.sort((a, b) => {
        const aN = (a.name || '').toLowerCase();
        const bN = (b.name || '').toLowerCase();
        return aN < bN ? -1 : (aN > bN ? 1 : 0);
      });
    }
    if (sortBy === 'name_desc') {
      return list.sort((a, b) => {
        const aN = (a.name || '').toLowerCase();
        const bN = (b.name || '').toLowerCase();
        return aN > bN ? -1 : (aN < bN ? 1 : 0);
      });
    }
    if (sortBy === 'selling_price' || sortBy === 'selling_price_asc') {
      return list.sort(
        (a, b) => (parseFloat(a.selling_price) || 0) - (parseFloat(b.selling_price) || 0)
      );
    }
    if (sortBy === 'selling_price_desc') {
      return list.sort(
        (a, b) => (parseFloat(b.selling_price) || 0) - (parseFloat(a.selling_price) || 0)
      );
    }
    if (sortBy === 'stock' || sortBy === 'stock_desc') {
      return list.sort((a, b) => (parseInt(b.quantity) || 0) - (parseInt(a.quantity) || 0));
    }
    if (sortBy === 'stock_asc') {
      return list.sort((a, b) => (parseInt(a.quantity) || 0) - (parseInt(b.quantity) || 0));
    }
    return list;
  }, [items, sortBy, hasNoImageFilter, hasNoSubcategoryFilter, hasNoSupplierFilter, selectedSupplier, activeSubcatIds, selectedStockStatus, minStockFilter, maxStockFilter, needsBarcodeFilter, hasNoWeightFilter, hasNoVolumeFilter, activeVariantIdByGroup]);

  // Pagination calculations (supports server-side pagination with client fallback)
  const totalItems = serverPagination ? serverTotalCount : sortedItems.length;
  const totalPages = serverPagination ? Math.max(1, serverTotalPages) : Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  const paginatedItems = useMemo(() => {
    if (serverPagination) {
      // In serverPagination mode, sortedItems is already the single requested page from backend!
      return sortedItems;
    }
    const start = (safePage - 1) * pageSize;
    return sortedItems.slice(start, start + pageSize);
  }, [serverPagination, sortedItems, safePage, pageSize]);

  // Visible item IDs on the CURRENT PAGE ONLY (in exact top-to-bottom visual render order)
  const visiblePageItemIds = useMemo(() => {
    const ids = [];
    paginatedItems.forEach((item) => {
      ids.push(item.id);
      if (item._isVariantGroupParent && expandedVariantGroups[item._variantGroupId]) {
        const otherVariants = (item._groupItems || []).filter((sib) => sib.id !== item.id);
        otherVariants.forEach((sib) => ids.push(sib.id));
      }
    });
    return ids;
  }, [paginatedItems, expandedVariantGroups]);

  const selectAllCheckboxRef = useRef(null);
  const lastCheckedIdRef = useRef(null);

  // Reset Shift anchor and clear off-page selections when page changes or exiting Edit Mode
  useEffect(() => {
    lastCheckedIdRef.current = null;
  }, [safePage, isEditMode]);

  const allPageSelected = useMemo(() => {
    return visiblePageItemIds.length > 0 && visiblePageItemIds.every((id) => selectedItemIds.includes(id));
  }, [visiblePageItemIds, selectedItemIds]);

  const somePageSelected = useMemo(() => {
    return !allPageSelected && visiblePageItemIds.some((id) => selectedItemIds.includes(id));
  }, [allPageSelected, visiblePageItemIds, selectedItemIds]);

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = somePageSelected;
    }
  }, [somePageSelected]);

  // Select All strictly for current page items ONLY (never touches other pages)
  const handleToggleSelectAllPage = () => {
    const pageSet = new Set(visiblePageItemIds);
    if (allPageSelected) {
      setSelectedItemIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      setSelectedItemIds(visiblePageItemIds);
    }
    lastCheckedIdRef.current = null;
  };

  const showFeedback = (msg) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(''), 3500);
  };

  const handleFieldChange = (itemId, field, value) => {
    if (isSectionRestricted && field === 'section_id') {
      return;
    }
    setDirtyItemIds((prev) => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    setEditBuffer((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {}),
        [field]: value,
      },
    }));
  };

  const handleDesignVariantFieldChange = (itemId, variantId, field, value) => {
    setDirtyItemIds((prev) => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    const sourceItem = allKnownItemsById.get(itemId);
    setEditBuffer((prev) => {
      const currentRow = prev[itemId] || (sourceItem ? buildInitialEditRow(sourceItem) : {});
      const currentVars = currentRow.design_variants || [];
      const updatedVars = currentVars.map((v) => {
        if (String(v.id) !== String(variantId)) return v;
        const nextVar = { ...v, [field]: value };
        if (field === 'image_id') {
          const matchedImg = (sourceItem?.images || []).find((im) => String(im.id) === String(value));
          nextVar.image_url = matchedImg ? matchedImg.image_url : null;
        }
        return nextVar;
      });
      return {
        ...prev,
        [itemId]: {
          ...currentRow,
          design_variants: updatedVars,
        },
      };
    });
  };

  const toggleSubcategory = (itemId, subcatId) => {
    setDirtyItemIds((prev) => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    setEditBuffer((prev) => {
      const currentIds = prev[itemId]?.subcategory_ids || [];
      let currentPrimary = prev[itemId]?.primary_subcategory_id;
      let updated;

      if (currentIds.includes(subcatId)) {
        updated = currentIds.filter((id) => id !== subcatId);
        if (currentPrimary === subcatId) {
          currentPrimary = updated.length > 0 ? updated[0] : null;
        }
      } else {
        updated = [...currentIds, subcatId];
        if (!currentPrimary) {
          currentPrimary = subcatId;
        }
      }

      return {
        ...prev,
        [itemId]: {
          ...prev[itemId],
          subcategory_ids: updated,
          primary_subcategory_id: currentPrimary,
        },
      };
    });
  };

  const setItemPrimarySubcategory = (itemId, subcatId) => {
    setDirtyItemIds((prev) => {
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    setEditBuffer((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {}),
        primary_subcategory_id: subcatId,
      },
    }));
  };

  const toggleSelectItem = (id) => {
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  // Shift+Click range selection (only while holding Shift key) & normal toggle otherwise
  const handleSelectItemWithShift = (id, e) => {
    e?.stopPropagation();
    const isShift = Boolean(e?.shiftKey);
    const anchorId = lastCheckedIdRef.current;

    if (isShift && anchorId !== null && anchorId !== id) {
      const idxA = visiblePageItemIds.indexOf(anchorId);
      const idxB = visiblePageItemIds.indexOf(id);
      if (idxA !== -1 && idxB !== -1) {
        const startIdx = Math.min(idxA, idxB);
        const endIdx = Math.max(idxA, idxB);
        const rangeIds = visiblePageItemIds.slice(startIdx, endIdx + 1);
        setSelectedItemIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
        lastCheckedIdRef.current = id;
        return;
      }
    }

    toggleSelectItem(id);
    lastCheckedIdRef.current = id;
  };

  // Bulk Delete
  const handleBulkDelete = async () => {
    if (selectedItemIds.length === 0) return;
    const confirmMsg = `Are you sure you want to permanently delete ${selectedItemIds.length} selected product(s)?`;
    if (!window.confirm(confirmMsg)) return;

    setDeletingBulk(true);
    setError('');
    try {
      await Promise.all(selectedItemIds.map((id) => deleteItem(id)));
      showFeedback(`Successfully deleted ${selectedItemIds.length} product(s).`);
      setSelectedItemIds([]);
      onItemsChanged?.();
    } catch (err) {
      setError(err.message || 'Failed to delete selected products.');
    } finally {
      setDeletingBulk(false);
    }
  };

  // Bulk Apply Changes to Selected Products in Edit Mode
  const handleApplyBulkChangesToInventory = (changes) => {
    const targetIds = selectedItemIds.length > 0 ? selectedItemIds : [];
    if (!targetIds || targetIds.length === 0) return;

    setEditBuffer((prev) => {
      const next = { ...prev };
      targetIds.forEach((id) => {
        const orig = items.find((it) => it.id === id);
        const currentEdit = next[id] || {
          name: orig?.name || '',
          cost_price: orig?.cost_price || '',
          selling_price: orig?.selling_price || '',
          mrp: orig?.mrp || '',
          section_id: orig?.section || orig?.section_details?.id || '',
          expiry_date: orig?.expiry_date || '',
          weight: orig?.weight || '',
          length: orig?.length || '',
          width: orig?.width || '',
          height: orig?.height || '',
          description: orig?.description || '',
          supplier_id: orig?.supplier ? (typeof orig.supplier === 'object' ? orig.supplier.id : orig.supplier) : '',
          hsn_code_id: orig?.hsn_code ? (typeof orig.hsn_code === 'object' ? orig.hsn_code.id : orig.hsn_code) : (orig?.hsn_code_id || ''),
          subcategory_ids: (orig?.subcategories || []).map((sc) => sc.id || sc),
          primary_subcategory_id: orig?.primary_subcategory?.id || orig?.primary_subcategory_id || '',
        };

        const updated = { ...currentEdit };

        // 1. Section
        if (changes.sectionId !== undefined && changes.sectionId !== null && !isSectionRestricted) {
          updated.section_id = changes.sectionId || '';
        }

        // 2. Supplier
        if (changes.supplierId !== undefined && changes.supplierId !== null) {
          updated.supplier_id = changes.supplierId || '';
        }

        // 2b. HSN Code
        if (changes.hsnCodeId !== undefined && changes.hsnCodeId !== null) {
          updated.hsn_code_id = changes.hsnCodeId || '';
        }

        // 3. Subcategory (Append mode)
        if (changes.subcategoryId) {
          const currentSubs = updated.subcategory_ids || [];
          if (!currentSubs.includes(changes.subcategoryId)) {
            updated.subcategory_ids = [...currentSubs, changes.subcategoryId];
          }
        }

        // 4. Cost Price
        if (changes.costPrice !== undefined && changes.costPrice !== '') {
          updated.cost_price = changes.costPrice;
        }

        // 5. Selling Price
        if (changes.sellingPrice !== undefined && changes.sellingPrice !== '') {
          updated.selling_price = changes.sellingPrice;
        }

        // 6. MRP
        if (changes.mrp !== undefined && changes.mrp !== '') {
          updated.mrp = changes.mrp;
        }

        // 7. Weight
        if (changes.weight !== undefined && changes.weight !== '') {
          updated.weight = changes.weight;
        }

        // 8. Expiry Date
        if (changes.expiryDate !== undefined && changes.expiryDate !== '') {
          updated.expiry_date = changes.expiryDate;
        }

        // 9. Description
        if (changes.description !== undefined && changes.description !== '') {
          updated.description = changes.description;
        }

        next[id] = updated;
      });
      return next;
    });

    setDirtyItemIds((prev) => {
      const next = new Set(prev);
      targetIds.forEach((id) => next.add(id));
      return next;
    });

    showFeedback(`Bulk updated fields for ${targetIds.length} product(s) in edit mode! Click "Save Changes" to commit.`);
  };

  // Helper to test if an edited item has genuine differences compared to original item
  const hasItemChanged = (original, edited) => {
    if (!original || !edited) return false;
    const norm = (val) => (val === null || val === undefined ? '' : String(val).trim());
    const normNum = (val) => {
      if (val === null || val === undefined || val === '') return '';
      const num = parseFloat(val);
      return isNaN(num) ? '' : String(num);
    };

    if (norm(edited.name) !== norm(original.name)) return true;
    if (normNum(edited.cost_price) !== normNum(original.cost_price)) return true;
    if (normNum(edited.selling_price) !== normNum(original.selling_price)) return true;
    if (normNum(edited.mrp) !== normNum(original.mrp)) return true;
    if (norm(edited.expiry_date) !== norm(original.expiry_date)) return true;
    if (normNum(edited.weight) !== normNum(original.weight)) return true;
    if (normNum(edited.length) !== normNum(original.length)) return true;
    if (normNum(edited.width) !== normNum(original.width)) return true;
    if (normNum(edited.height) !== normNum(original.height)) return true;
    if (norm(edited.description) !== norm(original.description)) return true;

    // Supplier comparison
    const origSupplierId = original.supplier ? (typeof original.supplier === 'object' ? original.supplier.id : original.supplier) : '';
    if (norm(edited.supplier_id) !== norm(origSupplierId)) return true;

    // HSN Code comparison
    const origHsnCodeId = original.hsn_code ? (typeof original.hsn_code === 'object' ? original.hsn_code.id : original.hsn_code) : (original.hsn_code_id || '');
    if (norm(edited.hsn_code_id) !== norm(origHsnCodeId)) return true;

    // Section comparison
    if (!isSectionRestricted) {
      const origSectionId = original.section ? (typeof original.section === 'object' ? original.section.id : original.section) : (original.section_details?.id || '');
      if (norm(edited.section_id) !== norm(origSectionId)) return true;
    }

    // Subcategories comparison
    const origSubcatIds = (original.subcategories || []).map((sc) => String(sc.id || sc)).sort().join(',');
    const editedSubcatIds = (edited.subcategory_ids || []).map(String).sort().join(',');
    if (origSubcatIds !== editedSubcatIds) return true;

    const origPrimId = original.primary_subcategory?.id || original.primary_subcategory_id || '';
    if (norm(edited.primary_subcategory_id) !== norm(origPrimId)) return true;

    return false;
  };

  const getDesignVariantDiffs = (original, edited) => {
    const origVars = original?.design_variants || [];
    const editVars = edited?.design_variants || [];
    const diffs = [];
    for (const ev of editVars) {
      const ov = origVars.find((v) => String(v.id) === String(ev.id));
      if (!ov) continue;
      const patch = {};
      if (String(ev.name || '').trim() !== String(ov.name || '').trim()) {
        patch.name = String(ev.name || '').trim();
      }
      const evQty = ev.quantity === '' ? 0 : parseInt(ev.quantity, 10);
      const ovQty = parseInt(ov.quantity ?? 0, 10);
      if (!isNaN(evQty) && evQty !== ovQty) {
        patch.quantity = evQty;
      }
      const evImg = ev.image_id ? String(ev.image_id) : '';
      const ovImg = (ov.image_id ?? ov.image) ? String(ov.image_id ?? ov.image) : '';
      if (evImg !== ovImg) {
        patch.image_id = evImg ? Number(evImg) : null;
      }
      if (Object.keys(patch).length > 0) {
        diffs.push({ id: ev.id, payload: patch });
      }
    }
    return diffs;
  };

  const executeCommitAllEdits = async (itemsToSave) => {
    setSavingEdits(true);
    setError('');
    try {
      const BATCH_SIZE = 5;
      for (let i = 0; i < itemsToSave.length; i += BATCH_SIZE) {
        const batch = itemsToSave.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async ({ id, payload, hasMainChanges, variantDiffs }) => {
            if (hasMainChanges) {
              await updateItem(id, payload);
            }
            if (Array.isArray(variantDiffs) && variantDiffs.length > 0) {
              for (const vd of variantDiffs) {
                await updateItemDesignVariant(id, vd.id, vd.payload);
              }
            }
          })
        );
      }

      showFeedback(`Saved changes for ${itemsToSave.length} product(s) successfully.`);
      setIsEditMode(false);
      setDirtyItemIds(new Set());
      setActiveDesignVariantByItem({});
      setDealPriceConfirmBatch(null);
      onItemsChanged?.();
    } catch (err) {
      setError(err.message || 'Failed to save product changes.');
    } finally {
      setSavingEdits(false);
    }
  };

  // Save All Changes made in Edit Mode (stocks are managed via immutable ledger in StockAdjustmentModal)
  const handleSaveAllEdits = async () => {
    setError('');
    try {
      // Find candidate items: either marked dirty or whose values actually differ
      const itemsToSave = [];
      const dealConflicts = [];

      for (const [idStr, edited] of Object.entries(editBuffer)) {
        const item = allKnownItemsById.get(Number(idStr)) || allKnownItemsById.get(idStr);
        if (!item || !edited) continue;

        const hasMainChanges = hasItemChanged(item, edited);
        const variantDiffs = getDesignVariantDiffs(item, edited);
        if (hasMainChanges || variantDiffs.length > 0) {
          const payload = {
            name: edited.name.trim(),
            cost_price: edited.cost_price,
            selling_price: edited.selling_price,
            mrp: edited.mrp === '' ? null : edited.mrp,
            section: isSectionRestricted && currentUser?.section ? currentUser.section : (edited.section_id || null),
            expiry_date: edited.expiry_date || null,
            weight: edited.weight === '' ? null : edited.weight,
            length: edited.length === '' ? null : edited.length,
            width: edited.width === '' ? null : edited.width,
            height: edited.height === '' ? null : edited.height,
            description: (edited.description || '').trim(),
            supplier: edited.supplier_id || null,
            hsn_code: edited.hsn_code_id || null,
            subcategories: edited.subcategory_ids,
            primary_subcategory: edited.primary_subcategory_id || null,
          };
          itemsToSave.push({ id: item.id, payload, hasMainChanges, variantDiffs });

          // Check if this item has an active deal and price changed from original standard price
          if (hasMainChanges && item?.active_deal) {
            const origSell = parseFloat(item.active_deal.original_selling_price);
            const origMrp = item.active_deal.original_mrp ? parseFloat(item.active_deal.original_mrp) : null;
            const newSell = parseFloat(edited.selling_price);
            const newMrp = edited.mrp === '' ? null : parseFloat(edited.mrp);

            if (newSell !== origSell || newMrp !== origMrp) {
              dealConflicts.push({
                item,
                newSellingPrice: newSell,
                newMrp: newMrp,
                deal: item.active_deal,
              });
            }
          }
        }
      }

      if (itemsToSave.length === 0) {
        showFeedback('No changes detected to save.');
        setIsEditMode(false);
        setDirtyItemIds(new Set());
        return;
      }

      // If any edited items have active deals with price changes, confirm before committing!
      if (dealConflicts.length > 0) {
        setDealPriceConfirmBatch({
          itemsToSave,
          dealConflicts,
        });
        return;
      }

      await executeCommitAllEdits(itemsToSave);
    } catch (err) {
      setError(err.message || 'Failed to save product changes.');
    }
  };

  // Bulk AI Product Generator for selected or filtered items
  const handleOpenAILaunchModal = () => {
    if (justDraggedRef.current) return;
    const targetItems = selectedItemIds.length > 0
      ? items.filter((it) => selectedItemIds.includes(it.id))
      : paginatedItems;
    if (!targetItems || targetItems.length === 0) {
      setError('No items available to generate descriptions for.');
      return;
    }
    setAiLaunchTargetItems(targetItems);
    setIsAiLaunchModalOpen(true);
  };

  const handleConfirmAILaunch = async ({ item_ids, generate_name_ids }) => {
    setGeneratingAI(true);
    setError('');
    setAiErrorDialogMessage(null);
    try {
      const res = await bulkAIGenerateDescriptions({ item_ids, generate_name_ids });
      setIsAiLaunchModalOpen(false);
      showFeedback(res.message || 'Background AI generation started!');
      if (res.job) {
        window.dispatchEvent(new CustomEvent('ai-job-started', { detail: res.job }));
        if (onStartAIDescriptionJob) {
          onStartAIDescriptionJob(res.job);
        }
      }
      onItemsChanged?.();
    } catch (err) {
      console.error("AI Generation error:", err);
      const errMsg = err.message || 'Failed to connect to AI Description server. Please verify your connection or local Vision worker.';
      setError(errMsg);
      setAiErrorDialogMessage(errMsg);
    } finally {
      setGeneratingAI(false);
    }
  };

  const getStockBadge = (qty) => {
    if (qty <= 0) {
      return (
        <span
          className="badge badge-danger"
          style={{ fontSize: '0.7rem', padding: '2px 6px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
        >
          <XCircle size={10} /> 0 Out
        </span>
      );
    }
    if (qty <= 5) {
      return (
        <span
          className="badge badge-warning"
          style={{ fontSize: '0.7rem', padding: '2px 6px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
        >
          <AlertTriangle size={10} /> {qty} Low
        </span>
      );
    }
    return (
      <span
        className="badge badge-success"
        style={{ fontSize: '0.7rem', padding: '2px 6px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
      >
        <CheckCircle2 size={10} /> {qty} in stock
      </span>
    );
  };

  const calculateMargin = (cost, selling) => {
    const c = parseFloat(cost) || 0;
    const s = parseFloat(selling) || 0;
    if (s <= 0) return null;
    const marginPct = ((s - c) / s) * 100;
    return marginPct.toFixed(1);
  };

  return (
    <div className="inv-table-root" style={{ display: 'flex', flexDirection: 'column', gap: '16px', position: 'relative' }}>
      {/* Search & Filter Top Bar */}
      <div
        className="glass-panel inv-toolbar"
        style={{
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          width: '100%',
          boxSizing: 'border-box',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {/* Search Input - Fills available horizontal space */}
        <div className="inv-search-wrap" style={{ position: 'relative', flex: '1 1 auto', minWidth: '200px' }}>
          <Search
            size={16}
            style={{
              position: 'absolute',
              left: '14px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
            }}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search product name, UID, section... (or scan barcode)"
            className="form-input"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              paddingLeft: '38px',
              paddingRight: searchQuery ? '36px' : '16px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.84rem',
              height: '36px',
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              title="Clear search"
              style={{
                position: 'absolute',
                right: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '4px',
                borderRadius: '50%',
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>

        {/* Sort Dropdown */}
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="form-select inv-sort-select"
          style={{
            flex: '0 0 170px',
            width: '170px',
            borderRadius: 'var(--radius-pill)',
            fontSize: '0.84rem',
            padding: '0 14px',
            height: '36px',
          }}
        >
          <option value="">Sort</option>
          <option value="name_asc">sort by A -&gt; Z</option>
          <option value="name_desc">sort by Z -&gt; A</option>
          <option value="selling_price">sort by selling price (low -&gt; high)</option>
          <option value="selling_price_desc">sort by selling price (high -&gt; low)</option>
          <option value="stock">sort by stock (high -&gt; low)</option>
          <option value="stock_asc">sort by stock (low -&gt; high)</option>
        </select>

        {/* Filter Toggle Button (Exact same size and form-select style as Sort dropdown) */}
        <button
          type="button"
          onClick={() => setIsFilterDropdownOpen(!isFilterDropdownOpen)}
          className="form-select inv-filter-btn"
          style={{
            flex: '0 0 170px',
            width: '170px',
            borderRadius: 'var(--radius-pill)',
            fontSize: '0.84rem',
            padding: '0 14px',
            height: '36px',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            cursor: 'pointer',
            background: isFilterDropdownOpen || activeFilterCount > 0 ? 'rgba(239, 68, 68, 0.08)' : undefined,
            borderColor: isFilterDropdownOpen || activeFilterCount > 0 ? 'var(--brand-primary)' : undefined,
            color: isFilterDropdownOpen || activeFilterCount > 0 ? 'var(--brand-primary)' : 'var(--text-primary)',
            fontWeight: 600,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
            <Filter size={14} />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span
                style={{
                  background: 'var(--brand-primary)',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '0 6px',
                  fontSize: '0.68rem',
                  fontWeight: 800,
                  lineHeight: '16px',
                }}
              >
                {activeFilterCount}
              </span>
            )}
          </div>
          <ChevronDown
            size={13}
            style={{
              transform: isFilterDropdownOpen ? 'rotate(180deg)' : 'none',
              transition: 'transform 0.2s ease',
              flexShrink: 0,
            }}
          />
        </button>

        {/* AI Description Studio Launcher Action Button */}
        <button
          type="button"
          onClick={() => {
            window.dispatchEvent(new CustomEvent('open-ai-studio', { detail: { jobId: 'active' } }));
            if (onStartAIDescriptionJob) onStartAIDescriptionJob({ id: 'active' });
          }}
          className="btn inv-ai-btn"
          style={{
            flex: '0 0 auto',
            borderRadius: 'var(--radius-pill)',
            fontSize: '0.84rem',
            padding: '0 16px',
            height: '36px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontWeight: 800,
            color: '#ffffff',
            background: 'var(--brand-primary)',
            border: 'none',
            boxShadow: '0 4px 14px var(--brand-ruby-glow, rgba(197, 34, 36, 0.35))',
            cursor: 'pointer',
          }}
          title="Open AI Description Studio to review, tweak, and overwrite descriptions"
        >
          <Sparkles size={15} />
          <span>AI Studio</span>
        </button>

        {/* Export to CSV Action Button */}
        {onOpenExportCsv && (
          <button
            type="button"
            onClick={onOpenExportCsv}
            disabled={isExportCsvLoading}
            className="btn btn-secondary inv-export-btn"
            style={{
              flex: '0 0 auto',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.84rem',
              padding: '0 14px',
              height: '36px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 700,
              color: 'var(--color-success)',
              borderColor: 'rgba(16, 185, 129, 0.4)',
              background: 'rgba(16, 185, 129, 0.08)',
              position: 'relative',
              overflow: 'hidden',
              cursor: isExportCsvLoading ? 'wait' : 'pointer',
              opacity: isExportCsvLoading ? 0.85 : 1,
            }}
            title={isExportCsvLoading ? 'Preparing and fetching full catalog for export...' : 'Export filtered inventory catalog to CSV'}
          >
            {isExportCsvLoading ? (
              <>
                <Loader2 size={12} className="animate-spin" style={{ flexShrink: 0 }} />
                <span style={{ fontSize: '0.80rem' }}>
                  {exportCsvProgress > 0 ? `Preparing (${exportCsvProgress}%)...` : 'Preparing CSV...'}
                </span>
                <span
                  style={{
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    width: '100%',
                    height: '4px',
                    backgroundColor: 'rgba(16, 185, 129, 0.2)',
                    overflow: 'hidden',
                  }}
                >
                  <span
                    style={{
                      display: 'block',
                      width: `${Math.max(8, Math.min(100, exportCsvProgress || 12))}%`,
                      height: '100%',
                      background: 'linear-gradient(90deg, #10B981, #34D399)',
                      borderRadius: '2px',
                      transition: 'width 0.18s ease-out',
                    }}
                  />
                </span>
              </>
            ) : (
              <>
                <FileSpreadsheet size={14} />
                <span>Export CSV</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Full-Width Expandable Filter Section (Strictly In One Line Only) */}
      {isFilterDropdownOpen && (
        <div
          className="glass-panel inv-filter-drawer"
          style={{
            position: 'relative',
            zIndex: 120,
            padding: '8px 12px',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface)',
            display: 'flex',
            flexDirection: 'row',
            flexWrap: 'nowrap',
            alignItems: 'center',
            gap: '8px',
            width: '100%',
            maxWidth: '100%',
            boxSizing: 'border-box',
            overflowX: 'auto',
            overflowY: 'hidden',
            whiteSpace: 'nowrap',
            WebkitOverflowScrolling: 'touch',
            scrollbarWidth: 'thin',
          }}
        >
          {/* Label / Filter Icon */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 700,
              fontSize: '0.82rem',
              color: 'var(--text-muted)',
              whiteSpace: 'nowrap',
              flex: '0 0 auto',
              flexShrink: 0,
              marginRight: '2px',
            }}
          >
            <Filter size={14} style={{ color: 'var(--brand-primary)' }} />
            <span>Filters:</span>
          </div>

          {/* 1. Multi-Select Subcategories Picker */}
          <div style={{ position: 'relative', flex: '0 0 auto', minWidth: '140px', maxWidth: '220px', zIndex: 130 }} ref={subcatFilterDropdownRef}>
            <button
              type="button"
              onClick={() => {
                if (!isSubcatFilterOpen) updateSubcatCoords();
                setIsSubcatFilterOpen(!isSubcatFilterOpen);
              }}
              className="form-select"
              style={{
                width: '100%',
                height: '36px',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.82rem',
                padding: '0 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                background: activeSubcatIds.length > 0 ? 'rgba(239, 68, 68, 0.08)' : undefined,
                borderColor: activeSubcatIds.length > 0 ? 'var(--brand-primary)' : undefined,
                color: activeSubcatIds.length > 0 ? 'var(--brand-primary)' : 'var(--text-primary)',
                fontWeight: activeSubcatIds.length > 0 ? 600 : 500,
                textAlign: 'left',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeSubcatIds.length === 0
                  ? `All Subcategories (${subcategories.length})`
                  : activeSubcatIds.length === 1
                  ? subcategories.find((s) => String(s.id) === activeSubcatIds[0])?.name || '1 Selected'
                  : `${activeSubcatIds.length} Subcategories`}
              </span>
              <ChevronDown
                size={13}
                style={{
                  transform: isSubcatFilterOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.2s ease',
                  flexShrink: 0,
                  marginLeft: '6px',
                }}
              />
            </button>

            {/* Floating Popover for Subcategories Multi-Select (Mounted to document.body to prevent clipping) */}
            {isSubcatFilterOpen &&
              createPortal(
                <div
                  ref={subcatMenuRef}
                  style={{
                    position: 'fixed',
                    top: `${subcatCoords.top}px`,
                    left: `${subcatCoords.left}px`,
                    zIndex: 99999,
                    width: '280px',
                    maxHeight: '340px',
                    background: 'var(--bg-surface-solid, #161B2C)',
                    border: '1px solid var(--border-strong, rgba(255, 255, 255, 0.18))',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: '0 16px 36px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255,255,255,0.08)',
                    padding: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  {/* Search input in picker */}
                  <div style={{ position: 'relative' }}>
                    <Search
                      size={13}
                      style={{
                        position: 'absolute',
                        left: '8px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        color: 'var(--text-muted)',
                      }}
                    />
                    <input
                      type="text"
                      value={subcatFilterQuery}
                      onChange={(e) => setSubcatFilterQuery(e.target.value)}
                      placeholder="Search subcategory..."
                      className="form-input"
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        paddingLeft: '28px',
                        fontSize: '0.78rem',
                        height: '28px',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    />
                  </div>

                  {/* Quick actions: Select All / Clear */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: '0.72rem',
                      padding: '0 2px',
                    }}
                  >
                    <button
                      type="button"
                      onClick={handleSelectAllSubcats}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--brand-primary)',
                        cursor: 'pointer',
                        fontWeight: 600,
                        padding: 0,
                      }}
                    >
                      Select All
                    </button>
                    {activeSubcatIds.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearAllSubcats}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        Clear ({activeSubcatIds.length})
                      </button>
                    )}
                  </div>

                  {/* Scrollable list */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                      maxHeight: '220px',
                      overflowY: 'auto',
                    }}
                  >
                    {filteredFilterSubcats.length === 0 ? (
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', textAlign: 'center', padding: '12px 0' }}>
                        No subcategory found
                      </div>
                    ) : (
                      filteredFilterSubcats.map((subcat) => {
                        const isChecked = activeSubcatIds.includes(String(subcat.id));
                        return (
                          <label
                            key={subcat.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              padding: '5px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: isChecked ? 'rgba(239, 68, 68, 0.1)' : 'transparent',
                              cursor: 'pointer',
                              fontSize: '0.78rem',
                              color: isChecked ? 'var(--brand-primary)' : 'inherit',
                              userSelect: 'none',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSubcatFilterItem(subcat.id)}
                              style={{ cursor: 'pointer', width: '14px', height: '14px', margin: 0 }}
                            />
                            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {subcat.name}
                            </span>
                            {subcat.category_name && (
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', opacity: 0.8 }}>
                                {subcat.category_name}
                              </span>
                            )}
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>,
                document.body
              )}
          </div>

          {/* 2. Supplier Filter */}
          <select
            value={hasNoSupplierFilter ? '__none__' : (selectedSupplier || '')}
            onChange={(e) => {
              const val = e.target.value;
              if (val === '__none__') {
                onSupplierChange && onSupplierChange('');
                onHasNoSupplierFilterChange && onHasNoSupplierFilterChange(true);
              } else {
                onHasNoSupplierFilterChange && onHasNoSupplierFilterChange(false);
                onSupplierChange && onSupplierChange(val);
              }
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '120px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              height: '36px',
              background: (selectedSupplier || hasNoSupplierFilter) ? 'rgba(239, 68, 68, 0.08)' : undefined,
              borderColor: (selectedSupplier || hasNoSupplierFilter) ? 'var(--brand-primary)' : undefined,
              color: (selectedSupplier || hasNoSupplierFilter) ? 'var(--brand-primary)' : 'var(--text-primary)',
              fontWeight: (selectedSupplier || hasNoSupplierFilter) ? 600 : 500,
              whiteSpace: 'nowrap',
            }}
          >
            <option value="">All Suppliers ({suppliers.length})</option>
            <option value="__none__">No Supplier Assigned</option>
            {suppliers.map((sup) => (
              <option key={sup.id} value={sup.id}>
                {sup.name}
              </option>
            ))}
          </select>

          {/* 2.5 Section Filter */}
          {isSectionRestricted ? (
            <div
              style={{
                flex: '0 0 auto',
                width: 'auto',
                minWidth: '120px',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.82rem',
                padding: '0 12px',
                height: '36px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                background: 'rgba(56, 189, 248, 0.12)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#38BDF8',
                fontWeight: 600,
                cursor: 'default',
                whiteSpace: 'nowrap',
              }}
              title="Your inventory access is restricted to your assigned section"
            >
              <Lock size={13} style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Section: {currentUser?.section_name || 'Assigned'}
              </span>
            </div>
          ) : (
            <select
              value={hasNoSectionFilter ? '__none__' : (selectedSection || '')}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__none__') {
                  onSectionChange && onSectionChange('');
                  onHasNoSectionFilterChange && onHasNoSectionFilterChange(true);
                } else {
                  onHasNoSectionFilterChange && onHasNoSectionFilterChange(false);
                  onSectionChange && onSectionChange(val);
                }
              }}
              className="form-select"
              style={{
                flex: '0 0 auto',
                width: 'auto',
                minWidth: '120px',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.82rem',
                padding: '0 12px',
                height: '36px',
                background: (selectedSection || hasNoSectionFilter) ? 'rgba(239, 68, 68, 0.08)' : undefined,
                borderColor: (selectedSection || hasNoSectionFilter) ? 'var(--brand-primary)' : undefined,
                color: (selectedSection || hasNoSectionFilter) ? 'var(--brand-primary)' : 'var(--text-primary)',
                fontWeight: (selectedSection || hasNoSectionFilter) ? 600 : 500,
                whiteSpace: 'nowrap',
              }}
            >
              <option value="">All Sections ({sections.length})</option>
              <option value="__none__">No Section Assigned</option>
              {sections.map((sec) => (
                <option key={sec.id} value={sec.id}>
                  {sec.name} {sec.code ? `(${sec.code})` : ''}
                </option>
              ))}
            </select>
          )}

          {/* 2.5 HSN Code Filter Dropdown */}
          {hsnCodes.length > 0 && (
            <select
              value={selectedHsnCode || ''}
              onChange={(e) => {
                onHsnCodeChange && onHsnCodeChange(e.target.value);
              }}
              className="form-select"
              style={{
                flex: '0 0 auto',
                width: 'auto',
                minWidth: '125px',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.82rem',
                padding: '0 12px',
                height: '36px',
                background: selectedHsnCode ? 'rgba(16, 185, 129, 0.12)' : undefined,
                borderColor: selectedHsnCode ? '#10B981' : undefined,
                color: selectedHsnCode ? '#059669' : 'var(--text-primary)',
                fontWeight: selectedHsnCode ? 700 : 500,
                whiteSpace: 'nowrap',
              }}
            >
              <option value="">All HSN Codes ({hsnCodes.length})</option>
              {hsnCodes.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.code} ({parseFloat(h.gst_rate)}% GST)
                </option>
              ))}
            </select>
          )}

          {/* 3. Stock Level: Advanced Range & Preset Popover */}
          <div style={{ position: 'relative', flex: '0 0 auto', minWidth: '120px', zIndex: 125 }} ref={stockPopoverRef}>
            <button
              type="button"
              onClick={() => {
                if (!isStockPopoverOpen) updateStockCoords();
                setIsStockPopoverOpen(!isStockPopoverOpen);
              }}
              className="form-select"
              style={{
                width: '100%',
                height: '36px',
                borderRadius: 'var(--radius-pill)',
                fontSize: '0.82rem',
                padding: '0 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
                background: (selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') ? 'rgba(239, 68, 68, 0.08)' : undefined,
                borderColor: (selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') ? 'var(--brand-primary)' : undefined,
                color: (selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') ? 'var(--brand-primary)' : 'var(--text-primary)',
                fontWeight: (selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') ? 600 : 500,
                textAlign: 'left',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {minStockFilter !== '' && maxStockFilter !== ''
                  ? `Stock: ${minStockFilter} – ${maxStockFilter}`
                  : minStockFilter !== ''
                  ? `Stock ≥ ${minStockFilter}`
                  : maxStockFilter !== ''
                  ? `Stock ≤ ${maxStockFilter}`
                  : selectedStockStatus === 'in_stock'
                  ? 'In Stock (>0)'
                  : selectedStockStatus === 'low'
                  ? 'Low Stock (≤5)'
                  : selectedStockStatus === 'out'
                  ? 'Out of Stock (0)'
                  : 'All Stock Levels'}
              </span>
              <ChevronDown
                size={13}
                style={{
                  transform: isStockPopoverOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.2s ease',
                  flexShrink: 0,
                  marginLeft: '6px',
                }}
              />
            </button>

            {/* Custom Stock Popover Dropdown (Mounted to document.body to prevent clipping) */}
            {isStockPopoverOpen &&
              createPortal(
                <div
                  ref={stockMenuRef}
                  style={{
                    position: 'fixed',
                    top: `${stockCoords.top}px`,
                    left: `${stockCoords.left}px`,
                    zIndex: 99999,
                    width: '270px',
                    background: 'var(--bg-surface-solid, #161B2C)',
                    border: '1px solid var(--border-strong, rgba(255, 255, 255, 0.18))',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: '0 16px 36px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255,255,255,0.08)',
                    padding: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-main)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                      Stock Level Filter
                    </span>
                    {(selectedStockStatus || minStockFilter !== '' || maxStockFilter !== '') && (
                      <button
                        type="button"
                        onClick={() => {
                          onStockStatusChange && onStockStatusChange('');
                          onMinStockFilterChange && onMinStockFilterChange('');
                          onMaxStockFilterChange && onMaxStockFilterChange('');
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--brand-primary)',
                          cursor: 'pointer',
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          padding: 0,
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  {/* Quick Presets */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '6px' }}>
                    {[
                      { label: 'All Levels', status: '', min: '', max: '' },
                      { label: 'In Stock (>0)', status: 'in_stock', min: '', max: '' },
                      { label: 'Low Stock (≤5)', status: 'low', min: '', max: '' },
                      { label: 'Out of Stock (0)', status: 'out', min: '', max: '' },
                      { label: '≤ 10 Units', status: '', min: '', max: '10' },
                      { label: '≥ 50 Units', status: '', min: '50', max: '' },
                    ].map((p, idx) => {
                      const isPresetActive =
                        selectedStockStatus === p.status &&
                        minStockFilter === p.min &&
                        maxStockFilter === p.max;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            onStockStatusChange && onStockStatusChange(p.status);
                            onMinStockFilterChange && onMinStockFilterChange(p.min);
                            onMaxStockFilterChange && onMaxStockFilterChange(p.max);
                          }}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 'var(--radius-sm)',
                            fontSize: '0.74rem',
                            fontWeight: isPresetActive ? 700 : 500,
                            background: isPresetActive ? 'rgba(239, 68, 68, 0.15)' : 'var(--bg-main, rgba(255,255,255,0.04))',
                            border: `1px solid ${isPresetActive ? 'var(--brand-primary)' : 'var(--border-subtle)'}`,
                            color: isPresetActive ? 'var(--brand-primary)' : 'var(--text-main)',
                            cursor: 'pointer',
                            textAlign: 'center',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '8px' }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginBottom: '6px', fontWeight: 600 }}>
                      Custom Numerical Range:
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <div style={{ flex: 1 }}>
                        <label style={{ fontSize: '0.66rem', color: 'var(--text-muted)', display: 'block', marginBottom: '2px' }}>Min (≥)</label>
                        <input
                          type="number"
                          min="0"
                          placeholder="e.g. 10"
                          value={minStockFilter}
                          onChange={(e) => {
                            onStockStatusChange && onStockStatusChange('');
                            onMinStockFilterChange && onMinStockFilterChange(e.target.value);
                          }}
                          className="form-input"
                          style={{ width: '100%', height: '28px', fontSize: '0.78rem', padding: '0 6px', boxSizing: 'border-box' }}
                        />
                      </div>
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem', marginTop: '14px' }}>to</span>
                      <div style={{ flex: 1 }}>
                        <label style={{ fontSize: '0.66rem', color: 'var(--text-muted)', display: 'block', marginBottom: '2px' }}>Max (≤)</label>
                        <input
                          type="number"
                          min="0"
                          placeholder="e.g. 100"
                          value={maxStockFilter}
                          onChange={(e) => {
                            onStockStatusChange && onStockStatusChange('');
                            onMaxStockFilterChange && onMaxStockFilterChange(e.target.value);
                          }}
                          className="form-input"
                          style={{ width: '100%', height: '28px', fontSize: '0.78rem', padding: '0 6px', boxSizing: 'border-box' }}
                        />
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsStockPopoverOpen(false)}
                    className="btn btn-primary btn-sm"
                    style={{ width: '100%', fontSize: '0.76rem', height: '28px', borderRadius: 'var(--radius-sm)', marginTop: '2px' }}
                  >
                    Apply Filter
                  </button>
                </div>,
                document.body
              )}
          </div>

          {/* 3. Image Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveImageFilter === '' ? 'has_image' : (effectiveImageFilter === 'has_image' ? 'no_image' : '');
              if (onHasImageFilterChange) onHasImageFilterChange(next);
              if (onHasNoImageFilterChange) onHasNoImageFilterChange(next === 'no_image');
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '115px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveImageFilter === 'has_image'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveImageFilter === 'no_image'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveImageFilter === 'has_image'
                ? '#10B981'
                : effectiveImageFilter === 'no_image'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveImageFilter === 'has_image'
                ? '#059669'
                : effectiveImageFilter === 'no_image'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveImageFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveImageFilter === 'has_image'
                ? 'Showing: Has Image (click for Has No Image)'
                : effectiveImageFilter === 'no_image'
                ? 'Showing: Has No Image (click to clear)'
                : 'Filter: Click to show only items with images'
            }
          >
            <ImageIcon size={14} />
            <span>
              {effectiveImageFilter === 'has_image'
                ? 'Has image'
                : effectiveImageFilter === 'no_image'
                ? 'Has no image'
                : 'Image (All)'}
            </span>
            {effectiveImageFilter && <Check size={12} />}
          </button>

          {/* 4. Subcategory Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveSubcatFilter === '' ? 'has_subcat' : (effectiveSubcatFilter === 'has_subcat' ? 'no_subcat' : '');
              if (onHasSubcategoryFilterStateChange) onHasSubcategoryFilterStateChange(next);
              if (onHasNoSubcategoryFilterChange) onHasNoSubcategoryFilterChange(next === 'no_subcat');
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '135px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveSubcatFilter === 'has_subcat'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveSubcatFilter === 'no_subcat'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveSubcatFilter === 'has_subcat'
                ? '#10B981'
                : effectiveSubcatFilter === 'no_subcat'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveSubcatFilter === 'has_subcat'
                ? '#059669'
                : effectiveSubcatFilter === 'no_subcat'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveSubcatFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveSubcatFilter === 'has_subcat'
                ? 'Showing: Has Subcategory (click for Has No Subcategory)'
                : effectiveSubcatFilter === 'no_subcat'
                ? 'Showing: Has No Subcategory (click to clear)'
                : 'Filter: Click to show only items with subcategories'
            }
          >
            <Layers size={14} />
            <span>
              {effectiveSubcatFilter === 'has_subcat'
                ? 'Has subcategory'
                : effectiveSubcatFilter === 'no_subcat'
                ? 'Has no sub category'
                : 'Subcategory (All)'}
            </span>
            {effectiveSubcatFilter && <Check size={12} />}
          </button>

          {/* 5. Barcode Status Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveBarcodeFilter === '' ? 'needs_barcode' : (effectiveBarcodeFilter === 'needs_barcode' ? 'barcode_printed' : '');
              if (onNeedsBarcodeFilterChange) onNeedsBarcodeFilterChange(next);
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '145px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveBarcodeFilter === 'needs_barcode'
                ? 'rgba(239, 68, 68, 0.12)'
                : effectiveBarcodeFilter === 'barcode_printed'
                ? 'rgba(16, 185, 129, 0.12)'
                : undefined,
              borderColor: effectiveBarcodeFilter === 'needs_barcode'
                ? 'var(--brand-primary)'
                : effectiveBarcodeFilter === 'barcode_printed'
                ? '#10B981'
                : undefined,
              color: effectiveBarcodeFilter === 'needs_barcode'
                ? 'var(--brand-primary)'
                : effectiveBarcodeFilter === 'barcode_printed'
                ? '#059669'
                : 'var(--text-primary)',
              fontWeight: effectiveBarcodeFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveBarcodeFilter === 'needs_barcode'
                ? 'Showing: Needs Barcode Printed (click for Barcode Already Printed)'
                : effectiveBarcodeFilter === 'barcode_printed'
                ? 'Showing: Barcode Already Printed (click to clear)'
                : 'Filter: Click to filter by barcode print status'
            }
          >
            <Barcode size={14} />
            <span>
              {effectiveBarcodeFilter === 'needs_barcode'
                ? 'Needs Barcode'
                : effectiveBarcodeFilter === 'barcode_printed'
                ? 'Barcode Printed'
                : 'Barcode (All)'}
            </span>
            {effectiveBarcodeFilter && <Check size={12} />}
          </button>

          {/* 6. Weight Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveWeightFilter === '' ? 'has_weight' : (effectiveWeightFilter === 'has_weight' ? 'no_weight' : '');
              if (onHasWeightFilterStateChange) onHasWeightFilterStateChange(next);
              if (onHasNoWeightFilterChange) onHasNoWeightFilterChange(next === 'no_weight');
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '115px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveWeightFilter === 'has_weight'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveWeightFilter === 'no_weight'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveWeightFilter === 'has_weight'
                ? '#10B981'
                : effectiveWeightFilter === 'no_weight'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveWeightFilter === 'has_weight'
                ? '#059669'
                : effectiveWeightFilter === 'no_weight'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveWeightFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveWeightFilter === 'has_weight'
                ? 'Showing: Has Weight (click for Has No Weight)'
                : effectiveWeightFilter === 'no_weight'
                ? 'Showing: Has No Weight (click to clear)'
                : 'Filter: Click to show only items with weight'
            }
          >
            <Scale size={14} />
            <span>
              {effectiveWeightFilter === 'has_weight'
                ? 'Has weight'
                : effectiveWeightFilter === 'no_weight'
                ? 'Has no weight'
                : 'Weight (All)'}
            </span>
            {effectiveWeightFilter && <Check size={12} />}
          </button>

          {/* 7. Volume / Dimensions Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveVolumeFilter === '' ? 'has_volume' : (effectiveVolumeFilter === 'has_volume' ? 'no_volume' : '');
              if (onHasVolumeFilterStateChange) onHasVolumeFilterStateChange(next);
              if (onHasNoVolumeFilterChange) onHasNoVolumeFilterChange(next === 'no_volume');
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '115px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveVolumeFilter === 'has_volume'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveVolumeFilter === 'no_volume'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveVolumeFilter === 'has_volume'
                ? '#10B981'
                : effectiveVolumeFilter === 'no_volume'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveVolumeFilter === 'has_volume'
                ? '#059669'
                : effectiveVolumeFilter === 'no_volume'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveVolumeFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveVolumeFilter === 'has_volume'
                ? 'Showing: Has Volume / Dimensions (click for Has No Volume)'
                : effectiveVolumeFilter === 'no_volume'
                ? 'Showing: Has No Volume (click to clear)'
                : 'Filter: Click to show items with dimensions'
            }
          >
            <Box size={14} />
            <span>
              {effectiveVolumeFilter === 'has_volume'
                ? 'Has volume'
                : effectiveVolumeFilter === 'no_volume'
                ? 'Has no volume'
                : 'Volume (All)'}
            </span>
            {effectiveVolumeFilter && <Check size={12} />}
          </button>

          {/* 8. HSN Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveHsnFilter === '' ? 'has_hsn' : (effectiveHsnFilter === 'has_hsn' ? 'no_hsn' : '');
              if (onHasHsnFilterStateChange) onHasHsnFilterStateChange(next);
              if (onHasNoHsnFilterChange) onHasNoHsnFilterChange(next === 'no_hsn');
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '110px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveHsnFilter === 'has_hsn'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveHsnFilter === 'no_hsn'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveHsnFilter === 'has_hsn'
                ? '#10B981'
                : effectiveHsnFilter === 'no_hsn'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveHsnFilter === 'has_hsn'
                ? '#059669'
                : effectiveHsnFilter === 'no_hsn'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveHsnFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveHsnFilter === 'has_hsn'
                ? 'Showing: Has HSN Code (click for Has No HSN)'
                : effectiveHsnFilter === 'no_hsn'
                ? 'Showing: Has No HSN Code (click to clear)'
                : 'Filter: Click to show items with HSN codes'
            }
          >
            <Tag size={14} />
            <span>
              {effectiveHsnFilter === 'has_hsn'
                ? 'Has HSN'
                : effectiveHsnFilter === 'no_hsn'
                ? 'No HSN'
                : 'HSN (All)'}
            </span>
            {effectiveHsnFilter && <Check size={12} />}
          </button>

          {/* 9. Colour / Design Variants Presence Tri-State Filter Button */}
          <button
            type="button"
            onClick={() => {
              const next = effectiveVariantsFilter === '' ? 'has_variants' : (effectiveVariantsFilter === 'has_variants' ? 'no_variants' : '');
              if (onHasVariantsFilterStateChange) onHasVariantsFilterStateChange(next);
            }}
            className="form-select"
            style={{
              flex: '0 0 auto',
              width: 'auto',
              minWidth: '120px',
              height: '36px',
              borderRadius: 'var(--radius-pill)',
              fontSize: '0.82rem',
              padding: '0 12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: effectiveVariantsFilter === 'has_variants'
                ? 'rgba(16, 185, 129, 0.12)'
                : effectiveVariantsFilter === 'no_variants'
                ? 'rgba(239, 68, 68, 0.12)'
                : undefined,
              borderColor: effectiveVariantsFilter === 'has_variants'
                ? '#10B981'
                : effectiveVariantsFilter === 'no_variants'
                ? 'var(--brand-primary)'
                : undefined,
              color: effectiveVariantsFilter === 'has_variants'
                ? '#059669'
                : effectiveVariantsFilter === 'no_variants'
                ? 'var(--brand-primary)'
                : 'var(--text-primary)',
              fontWeight: effectiveVariantsFilter ? 700 : 500,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              transition: 'all 0.15s ease',
            }}
            title={
              effectiveVariantsFilter === 'has_variants'
                ? 'Showing: Has Colours / Variants (click for Has No Variants)'
                : effectiveVariantsFilter === 'no_variants'
                ? 'Showing: Has No Variants (click to clear)'
                : 'Filter: Click to show items with colour/design variants'
            }
          >
            <Palette size={14} />
            <span>
              {effectiveVariantsFilter === 'has_variants'
                ? 'Has Colours'
                : effectiveVariantsFilter === 'no_variants'
                ? 'No Colours'
                : 'Colours (All)'}
            </span>
            {effectiveVariantsFilter && <Check size={12} />}
          </button>

          {/* Right Actions: Reset & Close */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '0 0 auto', flexShrink: 0, marginLeft: 'auto' }}>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.74rem', height: '30px', padding: '0 10px', borderRadius: 'var(--radius-pill)', whiteSpace: 'nowrap' }}
              >
                <RotateCcw size={11} />
                <span>Reset</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsFilterDropdownOpen(false)}
              className="btn btn-secondary btn-sm btn-icon"
              style={{ width: '30px', height: '30px', padding: 0, borderRadius: '50%', flexShrink: 0 }}
              title="Close Filters"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Notifications */}
      {feedback && (
        <div
          style={{
            padding: '10px 16px',
            background: 'var(--color-success-bg)',
            color: 'var(--color-success)',
            borderRadius: 'var(--radius-md)',
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <CheckCircle2 size={16} />
          <span>{feedback}</span>
        </div>
      )}
      {error && (
        <div
          style={{
            padding: '10px 16px',
            background: 'var(--color-danger-bg)',
            color: 'var(--color-danger)',
            borderRadius: 'var(--radius-md)',
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* Table Panel (Fitted with No Horizontal Scroll) */}
      <div
        className="glass-panel"
        style={{
          position: 'relative',
          zIndex: 1,
          overflow: 'hidden',
          padding: 0,
          borderRadius: 'var(--radius-lg)',
          border: isEditMode ? '1px solid var(--brand-primary)' : '1px solid var(--border-subtle)',
        }}
      >
        {/* Subtle Background Sync Bar (Non-blocking) */}
        {loading && items.length > 0 && (
          <div
            style={{
              height: '3px',
              width: '100%',
              background: 'rgba(239, 68, 68, 0.15)',
              overflow: 'hidden',
              position: 'relative',
            }}
          >
            <div
              style={{
                height: '100%',
                width: '40%',
                background: 'var(--brand-primary)',
                position: 'absolute',
                animation: 'indeterminateProgress 0.9s infinite ease-in-out',
                borderRadius: '2px',
              }}
            />
          </div>
        )}

        <div className={`inv-table-scroll ${isEditMode ? 'inv-table-scroll-editing' : ''}`}>
          <table className={`inv-table ${isEditMode ? 'inv-table-editing' : ''}`} style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr
                style={{
                  borderBottom: '1px solid var(--border-subtle)',
                  background: isEditMode ? 'rgba(239, 68, 68, 0.08)' : 'var(--bg-surface)',
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: isEditMode ? 'var(--brand-primary)' : 'var(--text-muted)',
                }}
              >
                {/* Select All Checkbox Header when in Edit Mode (Current Page Only) */}
                {isEditMode && (
                  <th
                    className="inv-th-select"
                    style={{ padding: '10px 8px', width: '32px', minWidth: '32px', textAlign: 'center' }}
                    title={allPageSelected ? 'Deselect all items on this page' : `Select all ${visiblePageItemIds.length} items on this page only`}
                  >
                    <input
                      ref={selectAllCheckboxRef}
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={handleToggleSelectAllPage}
                      style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: 'var(--brand-primary)' }}
                    />
                  </th>
                )}
                <th className="inv-th-photo" style={{ padding: '10px 8px', width: '74px', minWidth: '74px', textAlign: 'center' }}>Photo</th>
                <th className="inv-th-details" style={{ padding: '10px 10px', minWidth: '160px' }}>Product Details</th>
                <th className="inv-th-subcats" style={{ padding: '10px 8px', minWidth: '110px' }}>Subcategories</th>
                <th className="inv-th-uid" style={{ padding: '10px 8px', width: '95px', minWidth: '95px' }}>UID / Barcode</th>
                <th className="inv-th-section" style={{ padding: '10px 8px', width: '70px', minWidth: '70px' }}>Section</th>
                <th className="inv-th-stock" style={{ padding: '10px 8px', width: '88px', minWidth: '88px' }}>Stock</th>
                <th className="inv-th-cost" style={{ padding: '10px 8px', width: '68px', minWidth: '68px' }}>Cost</th>
                <th className="inv-th-selling" style={{ padding: '10px 8px', width: '74px', minWidth: '74px' }}>Selling</th>
                <th className="inv-th-mrp" style={{ padding: '10px 8px', width: '68px', minWidth: '68px' }}>MRP</th>
                <th className="inv-th-margin" style={{ padding: '10px 8px', width: '56px', minWidth: '56px' }}>Margin</th>
                <th className="inv-th-weight" style={{ padding: '10px 8px', width: '58px', minWidth: '58px' }}>Weight</th>
                <th className="inv-th-expiry" style={{ padding: '10px 8px', width: '85px', minWidth: '85px' }}>Expiry</th>
                <th className="inv-th-actions" style={{ padding: '10px 14px', width: '110px', minWidth: '110px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody style={{ opacity: loading && items.length > 0 ? 0.75 : 1, transition: 'opacity 0.15s ease' }}>
              {loading && items.length === 0 ? (
                <SkeletonInventoryRows rows={8} isEditMode={isEditMode} />
              ) : sortedItems.length === 0 ? (
                <tr>
                  <td colSpan={isEditMode ? 14 : 13} style={{ padding: '50px 20px', textAlign: 'center' }}>
                    <Package size={38} style={{ color: 'var(--text-muted)', marginBottom: '10px', opacity: 0.5 }} />
                    <h4 style={{ marginBottom: '4px', fontSize: '0.96rem' }}>No items match your filters</h4>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Try clearing search terms or registering a new product.
                    </p>
                  </td>
                </tr>
              ) : (
                paginatedItems.map((item) => {
                  const edited = editBuffer[item.id] || {
                    name: item.name,
                    cost_price: item.cost_price,
                    selling_price: item.selling_price,
                    mrp: item.mrp,
                    section_id: isSectionRestricted && currentUser?.section ? String(currentUser.section) : (item.section ? (typeof item.section === 'object' ? item.section.id : item.section) : (item.section_details?.id || '')),
                    expiry_date: item.expiry_date,
                    weight: item.weight,
                    length: item.length,
                    width: item.width,
                    height: item.height,
                    description: item.description,
                    subcategory_ids: (item.subcategories || []).map((sc) => sc.id),
                    design_variants: item.design_variants || [],
                  };
                  const editedDesignVars = edited.design_variants || item.design_variants || [];
                  const isDesignVariantItem = Boolean(item.has_variants && editedDesignVars.length > 0);
                  const selectedDesignVarId = isEditMode ? (activeDesignVariantByItem[item.id] || '') : '';
                  const selectedDesignVar = selectedDesignVarId
                    ? editedDesignVars.find((v) => String(v.id) === String(selectedDesignVarId)) || null
                    : null;
                  const isExclusiveDesignVarMode = Boolean(isEditMode && selectedDesignVar);

                  const costForMargin = isEditMode ? edited.cost_price : item.cost_price;
                  const sellingForMargin = isEditMode ? edited.selling_price : item.selling_price;
                  const marginPct = calculateMargin(costForMargin, sellingForMargin);
                  const isSelected = selectedItemIds.includes(item.id);
                  const isHovered = hoveredItemId === item.id;
                  const otherVariants = (item._groupItems || []).filter((sib) => sib.id !== item.id);

                  // Calculate derived volume and volumetric weight metrics
                  const effLength = isEditMode ? edited.length : item.length;
                  const effWidth = isEditMode ? edited.width : item.width;
                  const effHeight = isEditMode ? edited.height : item.height;
                  const volMetrics = calculateVolumeMetrics(effLength, effWidth, effHeight);

                  return (
                    <React.Fragment key={item.id}>
                      {/* LINE 1: Primary Product Information */}
                      <tr
                        className="inv-row-primary"
                        onClick={() => {
                          if (!isEditMode && onViewItem) {
                            onViewItem(item);
                          }
                        }}
                        onMouseEnter={() => setHoveredItemId(item.id)}
                        onMouseLeave={() => setHoveredItemId(null)}
                        style={{
                          borderBottom: 'none',
                          background: isSelected
                            ? 'rgba(239, 68, 68, 0.07)'
                            : isHovered
                            ? 'var(--bg-surface-hover)'
                            : 'transparent',
                          transition: 'background 0.15s ease',
                          fontSize: '0.82rem',
                          cursor: !isEditMode ? 'pointer' : 'default',
                        }}
                      >
                        {/* Select Checkbox (Edit Mode Only) */}
                        {isEditMode && (
                          <td
                            className="inv-cell-select"
                            rowSpan={2}
                            style={{
                              padding: '8px 4px',
                              textAlign: 'center',
                              verticalAlign: 'middle',
                              width: '32px',
                              minWidth: '32px',
                              borderBottom: '6px solid var(--border-subtle)',
                              background: isSelected ? 'rgba(239, 68, 68, 0.07)' : isHovered ? 'var(--bg-surface-hover)' : 'transparent',
                            }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onClick={(e) => handleSelectItemWithShift(item.id, e)}
                              onChange={() => {}}
                              style={{ width: '15px', height: '15px', cursor: 'pointer', accentColor: 'var(--brand-primary)' }}
                              title="Click to select, or Shift+Click to select range"
                            />
                          </td>
                        )}

                        {/* 1. Thumbnail Image (Spans both rows across the card) */}
                        <td
                          className="inv-cell-photo"
                          rowSpan={2}
                          style={{
                            padding: '6px 4px',
                            textAlign: 'center',
                            verticalAlign: 'top',
                            width: '56px',
                            minWidth: '56px',
                            position: 'relative',
                            borderBottom: item._isVariantGroupParent && expandedVariantGroups[item._variantGroupId] && otherVariants.length > 0 ? '1px dashed rgba(59, 130, 246, 0.3)' : '3px solid var(--border-subtle)',
                            background: isSelected ? 'rgba(239, 68, 68, 0.07)' : isHovered ? 'var(--bg-surface-hover)' : 'transparent',
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {(() => {
                            const imagesList = Array.isArray(item.images) && item.images.length > 0
                              ? item.images
                              : (item.primary_image_url ? [{ id: 'p', image_url: item.primary_image_url }] : []);
                            const imgCount = imagesList.length;
                            const curIdx = imgCount > 0 ? ((activeImageIndexByItem[item.id] || 0) % imgCount + imgCount) % imgCount : 0;
                            const curImgObj = imagesList[curIdx];
                            const variantImgUrl = isExclusiveDesignVarMode
                              ? (selectedDesignVar.image_url || imagesList.find((im) => String(im.id) === String(selectedDesignVar.image_id))?.image_url || null)
                              : null;
                            const currentSrc = variantImgUrl || curImgObj?.image_url || curImgObj?.image || item.primary_image_url || null;

                            const dVariants = item.design_variants || [];
                            const hasDesignVars = Boolean(item.has_variants && dVariants.length > 0);
                            const totalVarStock = dVariants.reduce((sum, v) => sum + (Number(v.quantity) || 0), 0);
                            const varSummary = dVariants.map((v) => `${v.name}: ${v.quantity}`).join(', ');

                            return (
                              <div style={{ position: 'relative', width: '48px', margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                                <div
                                  className="inv-thumb-box"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isEditMode) {
                                      if (onOpenImageModal) onOpenImageModal(item);
                                    } else if (currentSrc) {
                                      setLightboxImage({
                                        src: currentSrc,
                                        name: item.name + (imgCount > 1 ? ` (${curIdx + 1}/${imgCount})` : ''),
                                        uid: item.uid,
                                      });
                                    }
                                  }}
                                  onMouseEnter={() => setHoveredCarouselItemId(item.id)}
                                  onMouseLeave={() => setHoveredCarouselItemId((prev) => (prev === item.id ? null : prev))}
                                  style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: 'var(--radius-sm)',
                                    overflow: 'hidden',
                                    background: 'var(--bg-surface-hover)',
                                    border: isEditMode ? '1px dashed var(--brand-primary)' : '1px solid var(--border-subtle)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: isEditMode ? 'pointer' : (currentSrc ? 'zoom-in' : 'default'),
                                    transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                                    boxShadow: '0 2px 5px rgba(0,0,0,0.25)',
                                    position: 'relative',
                                    zIndex: 2,
                                  }}
                                  title={
                                    isEditMode
                                      ? `Manage image gallery for "${item.name}"`
                                      : (currentSrc ? `Click to enlarge "${item.name}" (${curIdx + 1}/${imgCount || 1})` : item.name)
                                  }
                                >
                                  {currentSrc ? (
                                    <img
                                      key={`${item.id}-${curIdx}`}
                                      src={currentSrc}
                                      alt={item.name}
                                      style={{
                                        width: '100%',
                                        height: '100%',
                                        objectFit: 'cover',
                                        animation: 'fadeIn 0.35s ease',
                                        pointerEvents: 'none',
                                      }}
                                    />
                                  ) : (
                                    <ImageIcon
                                      size={18}
                                      style={{
                                        color: isEditMode ? 'var(--brand-primary)' : 'var(--text-muted)',
                                        opacity: isEditMode ? 0.9 : 0.45,
                                      }}
                                    />
                                  )}

                                  {/* Multi-image Count Pip (subtle, non-blocking at bottom-right) */}
                                  {imgCount > 1 && (
                                    <div
                                      style={{
                                        position: 'absolute',
                                        bottom: '1px',
                                        right: '2px',
                                        background: 'rgba(0,0,0,0.75)',
                                        color: '#ffffff',
                                        fontSize: '0.55rem',
                                        fontWeight: 800,
                                        padding: '0 3px',
                                        borderRadius: '3px',
                                        lineHeight: 1.2,
                                        pointerEvents: 'none',
                                        backdropFilter: 'blur(2px)',
                                      }}
                                    >
                                      {curIdx + 1}/{imgCount}
                                    </div>
                                  )}
                                </div>

                                {/* Colour / Design Indicator Pill or Variant Photo Picker */}
                                {isExclusiveDesignVarMode && imagesList.length > 0 ? (
                                  <select
                                    value={selectedDesignVar.image_id || ''}
                                    onChange={(e) => handleDesignVariantFieldChange(item.id, selectedDesignVar.id, 'image_id', e.target.value ? Number(e.target.value) : null)}
                                    onClick={(e) => e.stopPropagation()}
                                    style={{
                                      marginTop: '3px',
                                      width: '48px',
                                      height: '18px',
                                      fontSize: '0.58rem',
                                      padding: '0 2px',
                                      borderRadius: '4px',
                                      background: 'var(--bg-surface)',
                                      color: 'var(--text-primary)',
                                      border: '1px solid var(--border-subtle)',
                                      cursor: 'pointer',
                                    }}
                                    title={`Assign photo for variant "${selectedDesignVar.name}"`}
                                  >
                                    <option value="">Auto</option>
                                    {imagesList.map((im, idx) => (
                                      <option key={im.id} value={im.id}>
                                        #{idx + 1}
                                      </option>
                                    ))}
                                  </select>
                                ) : hasDesignVars && (
                                  <div
                                    style={{
                                      marginTop: '3px',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '2px',
                                      padding: '1px 4px',
                                      borderRadius: '4px',
                                      fontSize: '0.58rem',
                                      fontWeight: 800,
                                      background: 'rgba(168, 85, 247, 0.16)',
                                      color: '#c084fc',
                                      border: '1px solid rgba(168, 85, 247, 0.35)',
                                      whiteSpace: 'nowrap',
                                      cursor: 'help',
                                    }}
                                    title={`Colours / Designs breakdown:\n${varSummary}\nTotal: ${totalVarStock} pcs`}
                                  >
                                    <Palette size={9} />
                                    <span>{dVariants.length} C</span>
                                  </div>
                                )}

                                {/* Continuous Tree Trunk Connector Line down to Child Variants */}
                                {item._isVariantGroupParent && expandedVariantGroups[item._variantGroupId] && otherVariants.length > 0 && (
                                  <div
                                    style={{
                                      position: 'absolute',
                                      left: '14px',
                                      top: '44px',
                                      bottom: 0,
                                      width: '2px',
                                      background: 'rgba(59, 130, 246, 0.65)',
                                      zIndex: 1,
                                    }}
                                  />
                                )}
                              </div>
                            );
                          })()}
                        </td>

                        {/* 2. Product Details */}
                        <td className="inv-cell-details" style={{ padding: '6px 8px 3px', maxWidth: '200px' }}>
                          {isEditMode ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }} onClick={(e) => e.stopPropagation()}>
                              {isExclusiveDesignVarMode ? (
                                <>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '125px' }} title={item.name}>
                                      {item.name}
                                    </span>
                                    <span
                                      style={{
                                        fontSize: '0.58rem',
                                        fontWeight: 700,
                                        padding: '0 4px',
                                        borderRadius: '3px',
                                        background: 'rgba(168, 85, 247, 0.16)',
                                        color: '#a855f7',
                                        border: '1px solid rgba(168, 85, 247, 0.35)',
                                        flexShrink: 0,
                                      }}
                                    >
                                      VARIANT
                                    </span>
                                  </div>
                                  <input
                                    type="text"
                                    value={selectedDesignVar.name}
                                    onChange={(e) => handleDesignVariantFieldChange(item.id, selectedDesignVar.id, 'name', e.target.value)}
                                    placeholder="Variant name *"
                                    className="form-input inv-edit-name-input"
                                    style={{ height: '26px', fontSize: '0.80rem', padding: '2px 6px', width: '100%', borderColor: 'rgba(168, 85, 247, 0.5)' }}
                                    required
                                  />
                                </>
                              ) : (
                                <input
                                  type="text"
                                  value={edited.name}
                                  onChange={(e) => handleFieldChange(item.id, 'name', e.target.value)}
                                  className="form-input inv-edit-name-input"
                                  style={{ height: '26px', fontSize: '0.80rem', padding: '2px 6px', width: '100%' }}
                                  required
                                />
                              )}

                              {isDesignVariantItem && (
                                <select
                                  value={selectedDesignVarId}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setActiveDesignVariantByItem((prev) => ({
                                      ...prev,
                                      [item.id]: val ? Number(val) : '',
                                    }));
                                  }}
                                  className="form-select"
                                  style={{
                                    height: '22px',
                                    fontSize: '0.69rem',
                                    fontWeight: 600,
                                    padding: '0 6px',
                                    borderRadius: 'var(--radius-xs)',
                                    background: isExclusiveDesignVarMode ? 'rgba(168, 85, 247, 0.1)' : 'var(--bg-surface-hover)',
                                    border: isExclusiveDesignVarMode ? '1px solid rgba(168, 85, 247, 0.45)' : '1px solid var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    width: '100%',
                                  }}
                                  title="Select a single variant to edit exclusively"
                                >
                                  <option value="">Main Product ({editedDesignVars.length} Variants)</option>
                                  {editedDesignVars.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.name} ({v.quantity} pcs)
                                    </option>
                                  ))}
                                </select>
                              )}

                              {item._isVariantGroupParent && (
                                <select
                                  value={item.id}
                                  onChange={(e) => {
                                    const newId = Number(e.target.value);
                                    const targetSib = (item._groupItems || []).find((s) => s.id === newId);
                                    if (targetSib && !editBuffer[newId]) {
                                      setEditBuffer((prev) => ({
                                        ...prev,
                                        [newId]: buildInitialEditRow(targetSib),
                                      }));
                                    }
                                    setActiveVariantIdByGroup((prev) => ({
                                      ...prev,
                                      [item._variantGroupId]: newId,
                                    }));
                                  }}
                                  className="form-select"
                                  style={{
                                    height: '22px',
                                    fontSize: '0.69rem',
                                    fontWeight: 600,
                                    padding: '0 6px',
                                    borderRadius: 'var(--radius-xs)',
                                    background: 'var(--bg-surface-hover)',
                                    border: '1px solid var(--border-subtle)',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    width: '100%',
                                  }}
                                  title="Switch which variant to edit exclusively"
                                >
                                  {(item._groupItems || []).map((sib) => (
                                    <option key={sib.id} value={sib.id}>
                                      {sib.variant_name || (sib.is_master_variant ? 'Original' : `Batch ${sib.uid}`)} ({sib.uid})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          ) : (
                            <div>
                              <div
                                className="inv-product-title"
                                style={{
                                  fontWeight: 700,
                                  fontSize: '0.82rem',
                                  color: 'var(--text-primary)',
                                  lineHeight: 1.2,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  transition: 'color 0.15s ease',
                                }}
                                onMouseEnter={(e) => {
                                  if (!isEditMode) e.currentTarget.style.color = 'var(--brand-primary)';
                                }}
                                onMouseLeave={(e) => {
                                  if (!isEditMode) e.currentTarget.style.color = 'var(--text-primary)';
                                }}
                                title={!isEditMode ? `Click to view full detail & analytics for "${item.name}"` : item.name}
                              >
                                {item.name}
                              </div>
                              {item.legacy_uid && item.legacy_uid !== item.uid && (
                                <div className="inv-legacy-uid" style={{ fontSize: '0.64rem', color: 'var(--text-muted)', marginTop: '1px' }}>
                                  Legacy: <span className="mono">{item.legacy_uid}</span>
                                </div>
                              )}
                              {/* Variant Family Folder/Tree Dropdown Toggle & Primary Switcher */}
                              {item._isVariantGroupParent && (
                                <div style={{ marginTop: '3px', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setExpandedVariantGroups((prev) => ({
                                        ...prev,
                                        [item._variantGroupId]: !prev[item._variantGroupId],
                                      }));
                                    }}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      background: expandedVariantGroups[item._variantGroupId] ? 'rgba(59, 130, 246, 0.18)' : 'rgba(59, 130, 246, 0.08)',
                                      border: `1px solid ${expandedVariantGroups[item._variantGroupId] ? 'var(--brand-primary)' : 'rgba(59, 130, 246, 0.3)'}`,
                                      color: 'var(--brand-primary)',
                                      borderRadius: 'var(--radius-pill)',
                                      padding: '1px 7px',
                                      fontSize: '0.68rem',
                                      fontWeight: 600,
                                      cursor: 'pointer',
                                      transition: 'all 0.15s ease',
                                    }}
                                    title="Click to view all variant sub-items in folder tree"
                                  >
                                    {expandedVariantGroups[item._variantGroupId] ? <FolderOpen size={11} /> : <Folder size={11} />}
                                    <span>{otherVariants.length} Variant{otherVariants.length > 1 ? 's' : ''}</span>
                                    <ChevronDown size={11} style={{ transform: expandedVariantGroups[item._variantGroupId] ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
                                  </button>

                                  <select
                                    value={item.id}
                                    onChange={(e) => {
                                      const newId = Number(e.target.value);
                                      setActiveVariantIdByGroup((prev) => ({
                                        ...prev,
                                        [item._variantGroupId]: newId,
                                      }));
                                    }}
                                    style={{
                                      height: '22px',
                                      fontSize: '0.68rem',
                                      padding: '0 4px',
                                      borderRadius: 'var(--radius-xs)',
                                      background: 'var(--bg-surface-hover)',
                                      border: '1px solid var(--border-subtle)',
                                      color: 'var(--text-secondary)',
                                      colorScheme: 'dark',
                                      cursor: 'pointer',
                                      maxWidth: '140px',
                                    }}
                                    title="Change which variant represents this product in the table"
                                  >
                                    {(item._groupItems || []).map((sib) => (
                                      <option key={sib.id} value={sib.id} style={{ background: '#161B2C', color: '#ffffff', padding: '4px 6px' }}>
                                        {sib.variant_name || (sib.is_master_variant ? 'Original' : `Batch ${sib.uid}`)} ({sib.uid})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 3. Subcategories */}
                        <td className="inv-cell-subcats" style={{ padding: '14px 8px 8px', maxWidth: '170px' }}>
                          {isEditMode ? (
                            (() => {
                              const subcatIds = edited.subcategory_ids || [];
                              const primId = edited.primary_subcategory_id || (subcatIds.length > 0 ? subcatIds[0] : null);
                              const primSub = primId ? subcategories.find((s) => s.id === primId) : null;

                              return (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    if (subcatPickerAnchor?.itemId === item.id) {
                                      setSubcatPickerAnchor(null);
                                      return;
                                    }
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setSubcatPickerAnchor({
                                      itemId: item.id,
                                      anchorEl: e.currentTarget,
                                      anchorRect: rect,
                                    });
                                  }}
                                  className="btn btn-secondary btn-sm inv-edit-subcat-btn"
                                  style={{
                                    padding: '2px 8px',
                                    fontSize: '0.72rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    width: '100%',
                                    justifyContent: 'space-between',
                                    height: '28px',
                                    borderRadius: 'var(--radius-sm)',
                                    border: primSub ? '1px solid rgba(245, 158, 11, 0.4)' : undefined,
                                  }}
                                  title={
                                    primSub
                                      ? `Primary Anchor: ${primSub.name} (${subcatIds.length} assigned)`
                                      : 'Click to assign subcategories and primary financial anchor'
                                  }
                                >
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                    {primSub ? (
                                      <>
                                        <span style={{ color: '#f59e0b', fontSize: '0.7rem' }}>★</span>
                                        <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{primSub.name}</span>
                                        {subcatIds.length > 1 && (
                                          <span style={{ color: 'var(--text-muted)', fontSize: '0.66rem' }}>
                                            (+{subcatIds.length - 1})
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <span>{subcatIds.length} subcat(s)</span>
                                    )}
                                  </span>
                                  <span>▾</span>
                                </button>
                              );
                            })()
                          ) : (
                            <SubcategoriesBadgeList
                              subcategories={item.subcategories}
                              primarySubcategory={item.primary_subcategory}
                              primarySubcategoryId={item.primary_subcategory_id}
                              isOpen={activeSubcatViewer?.itemId === item.id}
                              onOpenDropdown={(anchorEl, primSub, allSubs) => {
                                handleToggleSubcatViewer(item.id, item.name, anchorEl, primSub, allSubs);
                              }}
                            />
                          )}
                        </td>

                        {/* 4. UID / Barcode (Always Read-Only) */}
                        <td className="inv-cell-uid" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          <span
                            className="mono inv-uid-badge"
                            style={{
                              fontWeight: 700,
                              fontSize: '0.78rem',
                              padding: '1px 5px',
                              background: 'var(--bg-surface)',
                              borderRadius: 'var(--radius-xs)',
                              border: '1px solid var(--border-subtle)',
                              color: isEditMode ? 'var(--text-muted)' : 'inherit',
                            }}
                            title="UID is permanent and immutable"
                          >
                            {item.uid}
                          </span>
                          {item.needs_new_barcode_printed && (
                            <div style={{ marginTop: '3px' }}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPrintBarcode?.(item);
                                }}
                                className="badge badge-warning"
                                style={{
                                  fontSize: '0.64rem',
                                  padding: '2px 6px',
                                  lineHeight: 1.2,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '3px',
                                  fontWeight: 700,
                                  border: '1px solid rgba(245, 158, 11, 0.4)',
                                  background: 'rgba(245, 158, 11, 0.15)',
                                  color: '#F59E0B',
                                  borderRadius: 'var(--radius-xs)',
                                  transition: 'all 0.15s ease',
                                }}
                                onMouseEnter={(e) => (e.currentTarget.style.transform = 'scale(1.05)')}
                                onMouseLeave={(e) => (e.currentTarget.style.transform = 'scale(1)')}
                                title="Click to print barcode label now"
                              >
                                <span>⚠️ Print Label</span>
                              </button>
                            </div>
                          )}
                        </td>

                        {/* 5. Section Dropdown in Edit Mode / Badge in View Mode */}
                        <td className="inv-cell-section" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            isSectionRestricted ? (
                              <div
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  padding: '2px 8px',
                                  borderRadius: 'var(--radius-pill)',
                                  fontSize: '0.74rem',
                                  fontWeight: 700,
                                  background: 'rgba(56, 189, 248, 0.12)',
                                  color: '#38BDF8',
                                  border: '1px solid rgba(56, 189, 248, 0.35)',
                                  cursor: 'not-allowed',
                                }}
                                title="Section is locked to your assigned department"
                              >
                                <Lock size={10} style={{ flexShrink: 0 }} />
                                <span>{currentUser?.section_name || item.section_name || 'Assigned'}</span>
                              </div>
                            ) : (
                              <select
                                value={edited.section_id !== undefined ? (edited.section_id || '') : (item.section ? (typeof item.section === 'object' ? item.section.id : item.section) : '')}
                                onChange={(e) => handleFieldChange(item.id, 'section_id', e.target.value)}
                                className="form-select inv-edit-section-select"
                                style={{ height: '28px', fontSize: '0.78rem', padding: '2px 6px', minWidth: '95px' }}
                              >
                                <option value="">No Section</option>
                                {sections.map((sec) => (
                                  <option key={sec.id} value={sec.id}>
                                    {sec.name}
                                  </option>
                                ))}
                              </select>
                            )
                          ) : (item.section_name || item.section_details?.name || (typeof item.section === 'object' ? item.section?.name : null) || item.location_section) ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                              {(item.section_name || item.section_details?.name || (typeof item.section === 'object' ? item.section?.name : null)) && (
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    padding: '1px 6px',
                                    borderRadius: 'var(--radius-pill)',
                                    fontSize: '0.70rem',
                                    fontWeight: 700,
                                    background: `${item.section_color || item.section_details?.color || (typeof item.section === 'object' ? item.section?.color : '#3B82F6') || '#3B82F6'}18`,
                                    color: item.section_color || item.section_details?.color || (typeof item.section === 'object' ? item.section?.color : '#3B82F6') || '#3B82F6',
                                    border: `1px solid ${item.section_color || item.section_details?.color || (typeof item.section === 'object' ? item.section?.color : '#3B82F6') || '#3B82F6'}33`,
                                    width: 'fit-content',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: '6px',
                                      height: '6px',
                                      borderRadius: '50%',
                                      backgroundColor: item.section_color || item.section_details?.color || (typeof item.section === 'object' ? item.section?.color : '#3B82F6') || '#3B82F6',
                                    }}
                                  />
                                  <span>{item.section_name || item.section_details?.name || (typeof item.section === 'object' ? item.section?.name : '')}</span>
                                </div>
                              )}
                              {!item.section_name && !item.section_details?.name && item.location_section && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                  <MapPin size={10} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
                                  <span>{item.location_section}</span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>—</span>
                          )}
                        </td>

                        {/* 6. Stock Level (Protected Immutable Ledger Adjustment Button or Exclusive Variant Stock Input) */}
                        <td className="inv-cell-stock" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            isExclusiveDesignVarMode ? (
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={selectedDesignVar.quantity}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  handleDesignVariantFieldChange(
                                    item.id,
                                    selectedDesignVar.id,
                                    'quantity',
                                    raw === '' ? '' : Math.max(0, parseInt(raw, 10) || 0)
                                  );
                                }}
                                className="form-input mono"
                                style={{ height: '28px', fontSize: '0.8rem', padding: '2px 6px', width: '74px', borderColor: 'rgba(168, 85, 247, 0.5)' }}
                                title={`Edit stock strictly for "${selectedDesignVar.name}"`}
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => onQuickAdjust && onQuickAdjust(item)}
                                className="btn btn-secondary btn-sm inv-edit-stock-btn"
                                style={{
                                  padding: '3px 8px',
                                  fontSize: '0.74rem',
                                  height: '26px',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  borderRadius: 'var(--radius-pill)',
                                  border: '1px solid var(--border-focus)',
                                  background: 'rgba(239, 68, 68, 0.08)',
                                  color: 'var(--brand-primary)',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  whiteSpace: 'nowrap',
                                }}
                                title="Open Stock Adjustment Menu"
                              >
                                <ArrowUpDown size={11} />
                                <span>Adjust ({item.quantity})</span>
                              </button>
                            )
                          ) : (
                            getStockBadge(item.quantity)
                          )}
                        </td>

                        {/* 7. Cost Price */}
                        <td className="inv-cell-cost" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            <div className="inv-edit-price-wrapper" style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                              <span className="inv-currency-symbol" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>₹</span>
                              <input
                                type="number"
                                step="0.01"
                                value={edited.cost_price}
                                disabled={isExclusiveDesignVarMode}
                                title={isExclusiveDesignVarMode ? "Shared SKU price — select 'Main Product' to edit" : undefined}
                                onChange={(e) => handleFieldChange(item.id, 'cost_price', e.target.value)}
                                className="form-input mono inv-edit-cost-input"
                                style={{ height: '28px', fontSize: '0.8rem', padding: '2px 4px', width: '70px', opacity: isExclusiveDesignVarMode ? 0.5 : 1 }}
                              />
                            </div>
                          ) : (
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                              ₹{parseFloat(item.cost_price || 0).toFixed(2)}
                            </span>
                          )}
                        </td>

                        {/* 8. Selling Price */}
                        <td className="inv-cell-selling" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            <div className="inv-edit-price-wrapper" style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                              <span className="inv-currency-symbol" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>₹</span>
                              <input
                                type="number"
                                step="0.01"
                                value={edited.selling_price}
                                disabled={isExclusiveDesignVarMode}
                                title={isExclusiveDesignVarMode ? "Shared SKU price — select 'Main Product' to edit" : undefined}
                                onChange={(e) => handleFieldChange(item.id, 'selling_price', e.target.value)}
                                className="form-input mono inv-edit-selling-input"
                                style={{ height: '28px', fontSize: '0.82rem', padding: '2px 4px', width: '75px', fontWeight: 700, opacity: isExclusiveDesignVarMode ? 0.5 : 1 }}
                              />
                            </div>
                          ) : (
                            <span style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)', fontFamily: 'monospace' }}>
                              ₹{parseFloat(item.selling_price || 0).toFixed(2)}
                            </span>
                          )}
                        </td>

                        {/* 9. MRP */}
                        <td className="inv-cell-mrp" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            <div className="inv-edit-price-wrapper" style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                              <span className="inv-currency-symbol" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>₹</span>
                              <input
                                type="number"
                                step="0.01"
                                value={edited.mrp || ''}
                                placeholder="Auto"
                                disabled={isExclusiveDesignVarMode}
                                title={isExclusiveDesignVarMode ? "Shared SKU price — select 'Main Product' to edit" : undefined}
                                onChange={(e) => handleFieldChange(item.id, 'mrp', e.target.value)}
                                className="form-input mono inv-edit-mrp-input"
                                style={{ height: '28px', fontSize: '0.78rem', padding: '2px 4px', width: '70px', opacity: isExclusiveDesignVarMode ? 0.5 : 1 }}
                              />
                            </div>
                          ) : (
                            <>
                              <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                                ₹{parseFloat(item.effective_mrp || item.selling_price || 0).toFixed(2)}
                              </span>
                              {item.mrp === null && (
                                <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginLeft: '2px' }}>
                                  (=)
                                </span>
                              )}
                            </>
                          )}
                        </td>

                        {/* 10. Margin % (Always Read-Only, Computed Live) */}
                        <td className="inv-cell-margin" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {marginPct !== null ? (
                            <span
                              style={{
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                color: parseFloat(marginPct) >= 30 ? '#10B981' : parseFloat(marginPct) > 0 ? '#F59E0B' : 'var(--color-danger)',
                              }}
                              title="Margin is calculated strictly from cost and selling price"
                            >
                              {marginPct}%
                            </span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>—</span>
                          )}
                        </td>

                        {/* 11. Weight */}
                        <td className="inv-cell-weight" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            <input
                              type="number"
                              step="0.1"
                              value={edited.weight || ''}
                              placeholder="g"
                              onChange={(e) => handleFieldChange(item.id, 'weight', e.target.value)}
                              className="form-input inv-edit-weight-input"
                              style={{ height: '28px', fontSize: '0.76rem', padding: '2px 4px', width: '58px' }}
                            />
                          ) : item.weight ? (
                            <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                              {item.weight}g
                            </span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>—</span>
                          )}
                        </td>

                        {/* 12. Expiry */}
                        <td className="inv-cell-expiry" style={{ padding: '14px 8px 8px', whiteSpace: 'nowrap' }}>
                          {isEditMode ? (
                            <input
                              type="date"
                              value={edited.expiry_date || ''}
                              onChange={(e) => handleFieldChange(item.id, 'expiry_date', e.target.value)}
                              className="form-input mono inv-edit-expiry-input"
                              style={{ height: '28px', fontSize: '0.72rem', padding: '2px 3px', width: '105px' }}
                            />
                          ) : item.expiry_date ? (
                            <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                              {item.expiry_date}
                            </span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>—</span>
                          )}
                        </td>

                        {/* 13. Actions (Barcode Button + Edit Icon Button Only) */}
                        <td className="inv-cell-actions" style={{ padding: '14px 14px 8px', textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              onClick={() => onPrintBarcode(item)}
                              className="btn btn-secondary btn-sm"
                              style={{ padding: '3px 8px', fontSize: '0.74rem', height: '26px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              title="Print Barcode Tag"
                            >
                              <Printer size={11} />
                              <span>Barcode</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                if (onEditItem) {
                                  onEditItem(item);
                                } else if (onViewItem) {
                                  onViewItem(item);
                                }
                              }}
                              className="btn btn-secondary btn-sm btn-icon"
                              style={{ width: '26px', height: '26px', padding: 0 }}
                              title={isEditMode ? "Open Full Edit Modal" : "Edit Product & View Ledger"}
                            >
                              <Edit size={12} />
                            </button>

                            <button
                              type="button"
                              onClick={() => setBrokenItemTarget(item)}
                              disabled={!item?.quantity || Number(item.quantity) <= 0}
                              className="btn btn-secondary btn-sm btn-icon"
                              style={{
                                width: '26px',
                                height: '26px',
                                padding: 0,
                                background: (item?.quantity && Number(item.quantity) > 0) ? 'rgba(244, 63, 94, 0.12)' : 'rgba(255, 255, 255, 0.04)',
                                color: (item?.quantity && Number(item.quantity) > 0) ? '#f43f5e' : 'var(--text-muted)',
                                border: (item?.quantity && Number(item.quantity) > 0) ? '1px solid rgba(244, 63, 94, 0.35)' : '1px solid var(--border-subtle)',
                                cursor: (item?.quantity && Number(item.quantity) > 0) ? 'pointer' : 'not-allowed',
                              }}
                              title={(item?.quantity && Number(item.quantity) > 0) ? `Report Damaged Item: ${item.name}` : "Cannot report broken: Item is out of stock"}
                            >
                              <AlertOctagon size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* LINE 2: Dimensions, Volume, Volumetric Weight, and Description Sub-Row */}
                      <tr
                        className="inv-row-sub"
                        onClick={() => {
                          if (!isEditMode && onViewItem) {
                            onViewItem(item);
                          }
                        }}
                        onMouseEnter={() => setHoveredItemId(item.id)}
                        onMouseLeave={() => setHoveredItemId(null)}
                        style={{
                          borderBottom: '6px solid var(--border-subtle)',
                          background: isSelected
                            ? 'rgba(239, 68, 68, 0.05)'
                            : isHovered
                            ? 'var(--bg-surface-hover)'
                            : 'var(--bg-surface-subtle, rgba(255, 255, 255, 0.015))',
                          fontSize: '0.8rem',
                          cursor: !isEditMode ? 'pointer' : 'default',
                          transition: 'background 0.15s ease',
                        }}
                      >
                        <td
                          className="inv-cell-subinfo"
                          colSpan={12}
                          style={{
                            padding: '4px 14px 14px 10px',
                            verticalAlign: 'middle',
                            maxWidth: 0,
                          }}
                          onClick={(e) => isEditMode && e.stopPropagation()}
                        >
                          <div
                            className="inv-metrics-wrap"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '10px',
                              flexWrap: 'wrap',
                              width: '100%',
                              minHeight: '34px',
                            }}
                          >
                            {/* Dimensions Badge / Inline Inputs */}
                            {isEditMode ? (
                              <div
                                className="inv-dim-inputs"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  background: 'var(--bg-surface)',
                                  padding: '3px 12px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--border-subtle)',
                                  height: '32px',
                                  flexShrink: 0,
                                }}
                              >
                                <Ruler size={13} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
                                <span style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.74rem' }}>L:</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0"
                                  value={edited.length ?? ''}
                                  onChange={(e) => handleFieldChange(item.id, 'length', e.target.value)}
                                  placeholder="cm"
                                  className="form-input mono inv-edit-dim-input"
                                  style={{ height: '26px', fontSize: '0.78rem', padding: '1px 6px', width: '54px' }}
                                />
                                <span style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.74rem' }}>× W:</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0"
                                  value={edited.width ?? ''}
                                  onChange={(e) => handleFieldChange(item.id, 'width', e.target.value)}
                                  placeholder="cm"
                                  className="form-input mono inv-edit-dim-input"
                                  style={{ height: '26px', fontSize: '0.78rem', padding: '1px 6px', width: '54px' }}
                                />
                                <span style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.74rem' }}>× H:</span>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="0"
                                  value={edited.height ?? ''}
                                  onChange={(e) => handleFieldChange(item.id, 'height', e.target.value)}
                                  placeholder="cm"
                                  className="form-input mono inv-edit-dim-input"
                                  style={{ height: '26px', fontSize: '0.78rem', padding: '1px 6px', width: '54px' }}
                                />
                                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>cm</span>
                              </div>
                            ) : (
                              <div
                                className="badge inv-metric-badge inv-dim-badge"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  fontSize: '0.78rem',
                                  padding: '5px 12px',
                                  borderRadius: 'var(--radius-pill)',
                                  background: volMetrics.hasDimensions ? 'rgba(59, 130, 246, 0.12)' : 'var(--bg-surface-hover)',
                                  border: volMetrics.hasDimensions ? '1px solid rgba(59, 130, 246, 0.35)' : '1px solid var(--border-subtle)',
                                  color: volMetrics.hasDimensions ? '#60A5FA' : 'var(--text-muted)',
                                  fontWeight: 600,
                                  whiteSpace: 'nowrap',
                                  height: '28px',
                                  flexShrink: 0,
                                }}
                                title="Product dimensions (Length × Width × Height in cm)"
                              >
                                <Ruler size={13} />
                                <span>{volMetrics.dimensionsStr || 'Dimensions: —'}</span>
                              </div>
                            )}

                            {/* Calculated Physical Volume Badge */}
                            <div
                              className="badge inv-metric-badge inv-vol-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                fontSize: '0.78rem',
                                padding: '5px 12px',
                                borderRadius: 'var(--radius-pill)',
                                background: volMetrics.hasDimensions ? 'rgba(16, 185, 129, 0.12)' : 'var(--bg-surface-hover)',
                                border: volMetrics.hasDimensions ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid var(--border-subtle)',
                                color: volMetrics.hasDimensions ? '#34D399' : 'var(--text-muted)',
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                                height: '28px',
                                flexShrink: 0,
                              }}
                              title="Calculated physical volume (L × W × H in cm³)"
                            >
                              <Box size={13} />
                              <span>
                                {volMetrics.volumeCm3
                                  ? `Volume: ${volMetrics.volumeCm3} cm³ (${volMetrics.volumeLiters} L)`
                                  : 'Volume: —'}
                              </span>
                            </div>

                            {/* Calculated Volumetric Weight Badge */}
                            <div
                              className="badge inv-metric-badge inv-vwt-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                fontSize: '0.78rem',
                                padding: '5px 12px',
                                borderRadius: 'var(--radius-pill)',
                                background: volMetrics.hasDimensions ? 'rgba(245, 158, 11, 0.12)' : 'var(--bg-surface-hover)',
                                border: volMetrics.hasDimensions ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid var(--border-subtle)',
                                color: volMetrics.hasDimensions ? '#FBBF24' : 'var(--text-muted)',
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                                height: '28px',
                                flexShrink: 0,
                              }}
                              title="Volumetric weight for shipping ((L × W × H) / 5000 kg)"
                            >
                              <Scale size={13} />
                              <span>
                                {volMetrics.volumetricWeightKg
                                  ? `Volumetric: ${volMetrics.volumetricWeightKg} kg`
                                  : 'Volumetric: —'}
                              </span>
                            </div>

                            {/* Supplier Badge / Inline Selector */}
                            {isEditMode ? (
                              <div
                                className="inv-supplier-select-wrap"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  background: 'var(--bg-surface)',
                                  padding: '3px 10px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--border-subtle)',
                                  height: '32px',
                                  flexShrink: 0,
                                }}
                              >
                                <Truck size={13} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
                                <span style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.74rem' }}>Supplier:</span>
                                <select
                                  value={edited.supplier_id || ''}
                                  onChange={(e) => handleFieldChange(item.id, 'supplier_id', e.target.value || null)}
                                  className="form-select inv-edit-supplier-select"
                                  style={{ height: '26px', fontSize: '0.78rem', padding: '0 6px', minWidth: '130px', maxWidth: '180px' }}
                                >
                                  <option value="">No Supplier</option>
                                  {suppliers.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <div
                                className="badge inv-metric-badge inv-sup-badge"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  fontSize: '0.78rem',
                                  padding: '5px 12px',
                                  borderRadius: 'var(--radius-pill)',
                                  background: item.supplier_name ? 'rgba(139, 92, 246, 0.12)' : 'var(--bg-surface-hover)',
                                  border: item.supplier_name ? '1px solid rgba(139, 92, 246, 0.35)' : '1px solid var(--border-subtle)',
                                  color: item.supplier_name ? '#a78bfa' : 'var(--text-muted)',
                                  fontWeight: 600,
                                  whiteSpace: 'nowrap',
                                  height: '28px',
                                  flexShrink: 0,
                                }}
                                title={item.supplier_details ? `Supplier: ${item.supplier_name} (${[item.supplier_details.contact_person, item.supplier_details.phone, item.supplier_details.city].filter(Boolean).join(', ')})` : 'No supplier assigned'}
                              >
                                <Truck size={13} />
                                <span>{item.supplier_name ? `Supplier: ${item.supplier_name}` : 'Supplier: —'}</span>
                              </div>
                            )}

                            {/* HSN Code Badge / Inline Selector */}
                            {isEditMode ? (
                              <div
                                className="inv-hsn-select-wrap"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  background: 'var(--bg-surface)',
                                  padding: '3px 10px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--border-subtle)',
                                  height: '32px',
                                  flexShrink: 0,
                                }}
                              >
                                <Tag size={13} style={{ color: '#10B981', flexShrink: 0 }} />
                                <span style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.74rem' }}>HSN:</span>
                                <select
                                  value={edited.hsn_code_id || ''}
                                  onChange={(e) => handleFieldChange(item.id, 'hsn_code_id', e.target.value || null)}
                                  className="form-select inv-edit-hsn-select"
                                  style={{ height: '26px', fontSize: '0.78rem', padding: '0 6px', minWidth: '130px', maxWidth: '180px' }}
                                >
                                  <option value="">No HSN</option>
                                  {hsnCodes.map((h) => (
                                    <option key={h.id} value={h.id}>
                                      {h.code} ({h.gst_rate}% GST)
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <div
                                className="badge inv-metric-badge inv-hsn-badge"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  fontSize: '0.78rem',
                                  padding: '5px 12px',
                                  borderRadius: 'var(--radius-pill)',
                                  background: item.hsn_code ? 'rgba(16, 185, 129, 0.12)' : 'var(--bg-surface-hover)',
                                  border: item.hsn_code ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid var(--border-subtle)',
                                  color: item.hsn_code ? '#34D399' : 'var(--text-muted)',
                                  fontWeight: 600,
                                  whiteSpace: 'nowrap',
                                  height: '28px',
                                  flexShrink: 0,
                                }}
                                title={
                                  item.hsn_code
                                    ? `HSN Code: ${item.hsn_code.code} (${item.hsn_code.gst_rate}% GST${item.hsn_code.description ? ` - ${item.hsn_code.description}` : ''})`
                                    : 'No HSN code assigned'
                                }
                              >
                                <Tag size={13} />
                                <span>
                                  {item.hsn_code
                                    ? `HSN: ${item.hsn_code.code} (${item.hsn_code.gst_rate}%)`
                                    : 'HSN: —'}
                                </span>
                              </div>
                            )}

                            {/* Description Line / Field */}
                            {isEditMode ? (
                              <div className="inv-desc-input-wrap" style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 240px', minWidth: 0 }}>
                                <FileText size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                <input
                                  type="text"
                                  maxLength={500}
                                  value={edited.description || ''}
                                  onChange={(e) => handleFieldChange(item.id, 'description', e.target.value)}
                                  placeholder="Product description / notes (max 500 chars)..."
                                  className="form-input inv-edit-desc-input"
                                  style={{ height: '32px', fontSize: '0.82rem', padding: '4px 12px', width: '100%' }}
                                />
                              </div>
                            ) : (
                              <div
                                className="inv-desc-wrap"
                                style={{
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  gap: '6px',
                                  fontSize: '0.82rem',
                                  color: item.description ? 'var(--text-secondary)' : 'var(--text-muted)',
                                  flex: '1 1 240px',
                                  minWidth: 0,
                                  lineHeight: 1.45,
                                }}
                              >
                                <FileText
                                  size={13}
                                  style={{
                                    color: 'var(--text-muted)',
                                    flexShrink: 0,
                                    marginTop: '2.5px',
                                    opacity: item.description ? 0.75 : 0.45,
                                  }}
                                />
                                <span
                                  style={{
                                    display: '-webkit-box',
                                    WebkitLineClamp: 3,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    wordBreak: 'break-word',
                                    overflowWrap: 'anywhere',
                                    whiteSpace: 'normal',
                                    fontStyle: item.description ? 'normal' : 'italic',
                                  }}
                                  title={item.description || 'No description provided'}
                                >
                                  {item.description ? item.description : 'No description provided'}
                                </span>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Variant Sub-Items: Connected by Smooth Vector Folder Tree Lines, Scaled-Down Replicas of the Full Card */}
                      {item._isVariantGroupParent && expandedVariantGroups[item._variantGroupId] && otherVariants.length > 0 && (
                        otherVariants.map((sib, sIdx) => {
                          const isLastSib = sIdx === (otherVariants.length - 1);
                          const sibCost = parseFloat(sib.cost_price || 0);
                          const sibSelling = parseFloat(sib.selling_price || 0);
                          const sibEffectiveMrp = parseFloat(sib.effective_mrp || sib.mrp || sib.selling_price || 0);
                          const sibMargin = calculateMargin(sibCost, sibSelling);
                          const sibSelected = selectedItemIds.includes(sib.id);
                          const isSibHovered = hoveredItemId === sib.id;
                          const sibVolMetrics = calculateVolumeMetrics(sib.length, sib.width, sib.height);

                          return (
                            <React.Fragment key={`variant-sib-${sib.id}`}>
                              {/* SIBLING LINE 1: Scaled-Down Product Row */}
                              <tr
                                className="inv-row-primary inv-row-variant-primary"
                                onClick={() => !isEditMode && onViewItem?.(sib)}
                                onMouseEnter={() => setHoveredItemId(sib.id)}
                                onMouseLeave={() => setHoveredItemId(null)}
                                style={{
                                  borderBottom: 'none',
                                  background: sibSelected
                                    ? 'rgba(239, 68, 68, 0.07)'
                                    : isSibHovered
                                    ? 'rgba(59, 130, 246, 0.06)'
                                    : 'rgba(255, 255, 255, 0.015)',
                                  transition: 'background 0.15s ease',
                                  fontSize: '0.78rem',
                                  cursor: !isEditMode ? 'pointer' : 'default',
                                }}
                              >
                                {/* Select Checkbox in Edit Mode */}
                                {isEditMode && (
                                  <td
                                    className="inv-cell-select"
                                    rowSpan={2}
                                    style={{
                                      padding: '4px 2px',
                                      textAlign: 'center',
                                      verticalAlign: 'middle',
                                      width: '32px',
                                      minWidth: '32px',
                                      borderBottom: isLastSib ? '3px solid var(--border-subtle)' : '1px dashed rgba(255, 255, 255, 0.05)',
                                      background: sibSelected ? 'rgba(239, 68, 68, 0.07)' : isSibHovered ? 'rgba(59, 130, 246, 0.06)' : 'transparent',
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={sibSelected}
                                      onClick={(e) => handleSelectItemWithShift(sib.id, e)}
                                      onChange={() => {}}
                                      style={{ width: '13px', height: '13px', cursor: 'pointer', accentColor: 'var(--brand-primary)' }}
                                      title="Click to select, or Shift+Click to select range"
                                    />
                                  </td>
                                )}

                                {/* Sibling Thumbnail & Continuous Tree Connector Branch */}
                                <td
                                  className="inv-cell-photo"
                                  rowSpan={2}
                                  style={{
                                    padding: '6px 4px',
                                    textAlign: 'center',
                                    verticalAlign: 'top',
                                    width: '56px',
                                    minWidth: '56px',
                                    position: 'relative',
                                    borderBottom: isLastSib ? '3px solid var(--border-subtle)' : '1px dashed rgba(255, 255, 255, 0.05)',
                                    background: sibSelected ? 'rgba(239, 68, 68, 0.07)' : isSibHovered ? 'rgba(59, 130, 246, 0.06)' : 'transparent',
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div style={{ position: 'relative', width: '48px', height: '100%', minHeight: '68px', margin: '0 auto' }}>
                                    {/* Pixel-perfect vector tree lines */}
                                    <svg
                                      style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        width: '100%',
                                        height: '100%',
                                        pointerEvents: 'none',
                                        overflow: 'visible',
                                      }}
                                    >
                                      {/* Smooth curved branch arm to variant thumbnail */}
                                      <path
                                        d="M 14 0 L 14 12 Q 14 20 18 20 L 22 20"
                                        fill="none"
                                        stroke="rgba(59, 130, 246, 0.65)"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                      />
                                      {/* Continuous vertical trunk descending to subsequent siblings */}
                                      {!isLastSib && (
                                        <line
                                          x1="14"
                                          y1="20"
                                          x2="14"
                                          y2="100%"
                                          stroke="rgba(59, 130, 246, 0.65)"
                                          strokeWidth="2"
                                        />
                                      )}
                                    </svg>

                                    {/* Scaled-down Sibling Thumbnail Box */}
                                    <div
                                      className="inv-thumb-box"
                                      style={{
                                        width: '30px',
                                        height: '30px',
                                        borderRadius: 'var(--radius-xs)',
                                        overflow: 'hidden',
                                        background: 'var(--bg-surface-hover)',
                                        border: '1px solid var(--border-subtle)',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        cursor: sib.primary_image_url ? 'zoom-in' : 'default',
                                        position: 'absolute',
                                        left: '22px',
                                        top: '5px',
                                        zIndex: 2,
                                        boxShadow: '0 2px 5px rgba(0,0,0,0.3)',
                                        transition: 'all 0.15s ease',
                                      }}
                                      onClick={() => {
                                        if (sib.primary_image_url) {
                                          setLightboxImage({
                                            src: sib.primary_image_url,
                                            name: sib.name,
                                            uid: sib.uid,
                                          });
                                        }
                                      }}
                                      title={sib.primary_image_url ? `View full image for "${sib.name}"` : sib.name}
                                    >
                                      {sib.primary_image_url ? (
                                        <img
                                          src={sib.primary_image_url}
                                          alt={sib.name}
                                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                        />
                                      ) : (
                                        <ImageIcon size={14} style={{ color: 'var(--text-muted)', opacity: 0.5 }} />
                                      )}
                                    </div>
                                  </div>
                                </td>

                                {/* Product Details: Name, Variant/Batch Tag, and "Set as Main" Button */}
                                <td className="inv-cell-details" style={{ padding: '6px 8px 3px', maxWidth: '200px' }}>
                                  <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                                      <span
                                        style={{
                                          fontWeight: 700,
                                          fontSize: '0.80rem',
                                          color: 'var(--text-primary)',
                                          lineHeight: 1.2,
                                        }}
                                      >
                                        {sib.variant_name || (sib.is_master_variant ? 'Original' : `Batch ${sib.uid}`)}
                                      </span>
                                      {sib.is_master_variant && (
                                        <span
                                          style={{
                                            fontSize: '0.58rem',
                                            background: 'rgba(59, 130, 246, 0.2)',
                                            color: 'var(--brand-primary)',
                                            border: '1px solid rgba(59, 130, 246, 0.4)',
                                            borderRadius: '3px',
                                            padding: '1px 5px',
                                            fontWeight: 700,
                                          }}
                                        >
                                          ORIGINAL
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setActiveVariantIdByGroup((prev) => ({
                                            ...prev,
                                            [item._variantGroupId]: sib.id,
                                          }));
                                        }}
                                        className="btn btn-secondary btn-xs"
                                        style={{
                                          fontSize: '0.62rem',
                                          padding: '1px 6px',
                                          height: '19px',
                                          borderRadius: 'var(--radius-pill)',
                                          border: '1px solid var(--border-subtle)',
                                          lineHeight: 1,
                                        }}
                                        title="Display this variant as the top representative product"
                                      >
                                        Set as Main
                                      </button>
                                    </div>
                                    <div
                                      style={{
                                        fontSize: '0.68rem',
                                        color: 'var(--text-muted)',
                                        marginTop: '1px',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {sib.name}
                                    </div>
                                  </div>
                                </td>

                                {/* Subcategories - Compact display with automated dropdown overflow */}
                                <td className="inv-cell-subcats" style={{ padding: '6px 8px 3px', maxWidth: '170px' }}>
                                  <SubcategoriesBadgeList
                                    subcategories={sib.subcategories}
                                    primarySubcategory={sib.primary_subcategory || item.primary_subcategory}
                                    primarySubcategoryId={sib.primary_subcategory_id}
                                    fontSize="0.64rem"
                                    isOpen={activeSubcatViewer?.itemId === sib.id}
                                    onOpenDropdown={(anchorEl, primSub, allSubs) => {
                                      handleToggleSubcatViewer(sib.id, sib.name, anchorEl, primSub, allSubs);
                                    }}
                                  />
                                </td>

                                {/* UID / Barcode */}
                                <td className="inv-cell-uid" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span
                                    className="mono inv-uid-badge"
                                    style={{
                                      fontWeight: 700,
                                      fontSize: '0.74rem',
                                      padding: '1px 5px',
                                      background: 'var(--bg-surface)',
                                      borderRadius: 'var(--radius-xs)',
                                      border: '1px solid var(--border-subtle)',
                                      letterSpacing: '0.04em',
                                    }}
                                  >
                                    {sib.uid}
                                  </span>
                                  {sib.needs_new_barcode_printed && (
                                    <span
                                      className="badge badge-warning"
                                      style={{ fontSize: '0.58rem', padding: '1px 3px', marginLeft: '3px' }}
                                    >
                                      Print
                                    </span>
                                  )}
                                </td>

                                {/* Section */}
                                <td className="inv-cell-section" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  {sib.location_section ? (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                                      <MapPin size={10} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
                                      <span>{sib.location_section}</span>
                                    </div>
                                  ) : (
                                    <span style={{ color: 'var(--text-muted)', fontSize: '0.70rem' }}>—</span>
                                  )}
                                </td>

                                {/* Stock */}
                                <td className="inv-cell-stock" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  {getStockBadge(sib.quantity)}
                                </td>

                                {/* Cost Price */}
                                <td className="inv-cell-cost" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                    ₹{sibCost.toFixed(2)}
                                  </span>
                                </td>

                                {/* Selling Price */}
                                <td className="inv-cell-selling" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)', fontFamily: 'monospace' }}>
                                    ₹{sibSelling.toFixed(2)}
                                  </span>
                                </td>

                                {/* MRP */}
                                <td className="inv-cell-mrp" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                                    ₹{sibEffectiveMrp.toFixed(2)}
                                  </span>
                                </td>

                                {/* Margin */}
                                <td className="inv-cell-margin" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  {sibMargin !== null ? (
                                    <span
                                      style={{
                                        fontSize: '0.72rem',
                                        fontWeight: 700,
                                        color: parseFloat(sibMargin) >= 30 ? '#10B981' : parseFloat(sibMargin) > 0 ? '#F59E0B' : 'var(--color-danger)',
                                      }}
                                    >
                                      {sibMargin}%
                                    </span>
                                  ) : (
                                    <span style={{ color: 'var(--text-muted)', fontSize: '0.70rem' }}>—</span>
                                  )}
                                </td>

                                {/* Weight */}
                                <td className="inv-cell-weight" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                    {sib.weight ? `${sib.weight}g` : '—'}
                                  </span>
                                </td>

                                {/* Expiry */}
                                <td className="inv-cell-expiry" style={{ padding: '6px 8px 3px', whiteSpace: 'nowrap' }}>
                                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                                    {sib.expiry_date || '—'}
                                  </span>
                                </td>

                                {/* Actions */}
                                <td className="inv-cell-actions" style={{ padding: '6px 14px 3px 6px', textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', justifyContent: 'flex-end' }}>
                                    <button
                                      type="button"
                                      onClick={() => onPrintBarcode?.(sib)}
                                      className="btn btn-secondary btn-sm"
                                      style={{ padding: '2px 7px', fontSize: '0.70rem', height: '24px', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                                      title="Print Barcode Tag"
                                    >
                                      <Printer size={10} />
                                      <span>Barcode</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (onEditItem) onEditItem(sib);
                                        else if (onViewItem) onViewItem(sib);
                                      }}
                                      className="btn btn-secondary btn-sm btn-icon"
                                      style={{ width: '24px', height: '24px', padding: 0 }}
                                      title="Edit Variant"
                                    >
                                      <Edit size={11} />
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => setBrokenItemTarget(sib)}
                                      disabled={!sib?.quantity || Number(sib.quantity) <= 0}
                                      className="btn btn-secondary btn-sm btn-icon"
                                      style={{
                                        width: '24px',
                                        height: '24px',
                                        padding: 0,
                                        background: (sib?.quantity && Number(sib.quantity) > 0) ? 'rgba(244, 63, 94, 0.12)' : 'rgba(255, 255, 255, 0.04)',
                                        color: (sib?.quantity && Number(sib.quantity) > 0) ? '#f43f5e' : 'var(--text-muted)',
                                        border: (sib?.quantity && Number(sib.quantity) > 0) ? '1px solid rgba(244, 63, 94, 0.35)' : '1px solid var(--border-subtle)',
                                        cursor: (sib?.quantity && Number(sib.quantity) > 0) ? 'pointer' : 'not-allowed',
                                      }}
                                      title={(sib?.quantity && Number(sib.quantity) > 0) ? `Report Damaged Variant: ${sib.name}` : "Cannot report broken: Out of stock"}
                                    >
                                      <AlertOctagon size={11} />
                                    </button>
                                  </div>
                                </td>
                              </tr>

                              {/* SIBLING LINE 2: Scaled-Down Dimensions, Volume, Volumetric Weight, Supplier, and Description Sub-Row */}
                              <tr
                                className="inv-row-sub inv-row-variant-sub"
                                onClick={() => !isEditMode && onViewItem?.(sib)}
                                onMouseEnter={() => setHoveredItemId(sib.id)}
                                onMouseLeave={() => setHoveredItemId(null)}
                                style={{
                                  borderBottom: isLastSib ? '3px solid var(--border-subtle)' : '1px dashed rgba(255, 255, 255, 0.05)',
                                  background: sibSelected
                                    ? 'rgba(239, 68, 68, 0.05)'
                                    : isSibHovered
                                    ? 'rgba(59, 130, 246, 0.05)'
                                    : 'rgba(255, 255, 255, 0.01)',
                                  fontSize: '0.76rem',
                                  cursor: !isEditMode ? 'pointer' : 'default',
                                  transition: 'background 0.15s ease',
                                }}
                              >
                                <td
                                  className="inv-cell-subinfo"
                                  colSpan={12}
                                  style={{
                                    padding: '2px 14px 10px 10px',
                                    verticalAlign: 'middle',
                                    maxWidth: 0,
                                  }}
                                  onClick={(e) => isEditMode && e.stopPropagation()}
                                >
                                  <div
                                    className="inv-metrics-wrap"
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '8px',
                                      flexWrap: 'wrap',
                                      width: '100%',
                                      minHeight: '26px',
                                    }}
                                  >
                                    {/* Dimensions Badge */}
                                    <div
                                      className="badge inv-metric-badge inv-dim-badge"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: '0.72rem',
                                        padding: '3px 9px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: sibVolMetrics.hasDimensions ? 'rgba(59, 130, 246, 0.10)' : 'var(--bg-surface-hover)',
                                        border: sibVolMetrics.hasDimensions ? '1px solid rgba(59, 130, 246, 0.3)' : '1px solid var(--border-subtle)',
                                        color: sibVolMetrics.hasDimensions ? '#60A5FA' : 'var(--text-muted)',
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                        height: '24px',
                                        flexShrink: 0,
                                      }}
                                      title="Variant dimensions (Length × Width × Height in cm)"
                                    >
                                      <Ruler size={11} />
                                      <span>{sibVolMetrics.dimensionsStr || 'Dimensions: —'}</span>
                                    </div>

                                    {/* Physical Volume Badge */}
                                    <div
                                      className="badge inv-metric-badge inv-vol-badge"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: '0.72rem',
                                        padding: '3px 9px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: sibVolMetrics.hasDimensions ? 'rgba(16, 185, 129, 0.10)' : 'var(--bg-surface-hover)',
                                        border: sibVolMetrics.hasDimensions ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid var(--border-subtle)',
                                        color: sibVolMetrics.hasDimensions ? '#34D399' : 'var(--text-muted)',
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                        height: '24px',
                                        flexShrink: 0,
                                      }}
                                      title="Calculated physical volume (L × W × H in cm³)"
                                    >
                                      <Box size={11} />
                                      <span>
                                        {sibVolMetrics.volumeCm3
                                          ? `Volume: ${sibVolMetrics.volumeCm3} cm³ (${sibVolMetrics.volumeLiters} L)`
                                          : 'Volume: —'}
                                      </span>
                                    </div>

                                    {/* Volumetric Weight Badge */}
                                    <div
                                      className="badge inv-metric-badge inv-vwt-badge"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: '0.72rem',
                                        padding: '3px 9px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: sibVolMetrics.hasDimensions ? 'rgba(245, 158, 11, 0.10)' : 'var(--bg-surface-hover)',
                                        border: sibVolMetrics.hasDimensions ? '1px solid rgba(245, 158, 11, 0.3)' : '1px solid var(--border-subtle)',
                                        color: sibVolMetrics.hasDimensions ? '#FBBF24' : 'var(--text-muted)',
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                        height: '24px',
                                        flexShrink: 0,
                                      }}
                                      title="Volumetric weight ((L × W × H) / 5000 kg)"
                                    >
                                      <Scale size={11} />
                                      <span>
                                        {sibVolMetrics.volumetricWeightKg
                                          ? `Volumetric: ${sibVolMetrics.volumetricWeightKg} kg`
                                          : 'Volumetric: —'}
                                      </span>
                                    </div>

                                    {/* Supplier Badge */}
                                    <div
                                      className="badge inv-metric-badge inv-sup-badge"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: '0.72rem',
                                        padding: '3px 9px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: sib.supplier_name ? 'rgba(139, 92, 246, 0.10)' : 'var(--bg-surface-hover)',
                                        border: sib.supplier_name ? '1px solid rgba(139, 92, 246, 0.3)' : '1px solid var(--border-subtle)',
                                        color: sib.supplier_name ? '#a78bfa' : 'var(--text-muted)',
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                        height: '24px',
                                        flexShrink: 0,
                                      }}
                                    >
                                      <Truck size={11} />
                                      <span>{sib.supplier_name ? `Supplier: ${sib.supplier_name}` : 'Supplier: —'}</span>
                                    </div>

                                    {/* HSN Code Badge */}
                                    <div
                                      className="badge inv-metric-badge inv-hsn-badge"
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: '0.72rem',
                                        padding: '3px 9px',
                                        borderRadius: 'var(--radius-pill)',
                                        background: sib.hsn_code ? 'rgba(16, 185, 129, 0.10)' : 'var(--bg-surface-hover)',
                                        border: sib.hsn_code ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid var(--border-subtle)',
                                        color: sib.hsn_code ? '#34D399' : 'var(--text-muted)',
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                        height: '24px',
                                        flexShrink: 0,
                                      }}
                                      title={
                                        sib.hsn_code
                                          ? `HSN Code: ${sib.hsn_code.code} (${sib.hsn_code.gst_rate}% GST${sib.hsn_code.description ? ` - ${sib.hsn_code.description}` : ''})`
                                          : 'No HSN code assigned'
                                      }
                                    >
                                      <Tag size={11} />
                                      <span>{sib.hsn_code ? `HSN: ${sib.hsn_code.code} (${sib.hsn_code.gst_rate}%)` : 'HSN: —'}</span>
                                    </div>

                                    {/* Description Snippet */}
                                    <div
                                      className="inv-desc-wrap"
                                      style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '5px',
                                        fontSize: '0.74rem',
                                        color: sib.description ? 'var(--text-secondary)' : 'var(--text-muted)',
                                        flex: '1 1 200px',
                                        minWidth: 0,
                                        lineHeight: 1.4,
                                      }}
                                    >
                                      <FileText
                                        size={11}
                                        style={{
                                          color: 'var(--text-muted)',
                                          flexShrink: 0,
                                          marginTop: '2px',
                                          opacity: sib.description ? 0.75 : 0.45,
                                        }}
                                      />
                                      <span
                                        style={{
                                          display: '-webkit-box',
                                          WebkitLineClamp: 2,
                                          WebkitBoxOrient: 'vertical',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          wordBreak: 'break-word',
                                          overflowWrap: 'anywhere',
                                          whiteSpace: 'normal',
                                          fontStyle: sib.description ? 'normal' : 'italic',
                                        }}
                                        title={sib.description || 'No description provided'}
                                      >
                                        {sib.description || 'No description provided'}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            </React.Fragment>
                          );
                        })
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Summary & Pagination Controls */}
        <div
          className="inv-pagination"
          style={{
            padding: '12px 18px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.8rem',
            color: 'var(--text-muted)',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          {/* Left: Range Summary & Per Page Selector */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span>
              Showing{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {totalItems > 0 ? (safePage - 1) * pageSize + 1 : 0}
              </strong>
              {' – '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {Math.min(safePage * pageSize, totalItems)}
              </strong>{' '}
              of <strong style={{ color: 'var(--text-primary)' }}>{totalItems}</strong> product(s)
              {isEditMode && selectedItemIds.length > 0 && (
                <span style={{ marginLeft: '10px', color: 'var(--brand-primary)', fontWeight: 700 }}>
                  ({selectedItemIds.length} selected)
                </span>
              )}
            </span>

            {/* Items Per Page Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '6px' }}>
              <span style={{ fontSize: '0.76rem' }}>Per page:</span>
              <select
                value={pageSize}
                onChange={(e) => handlePageSizeChange(e.target.value)}
                className="form-select"
                style={{
                  height: '28px',
                  padding: '0 8px',
                  fontSize: '0.76rem',
                  borderRadius: 'var(--radius-sm)',
                  cursor: 'pointer',
                  width: 'auto',
                }}
              >
                <option value="10">10</option>
                <option value="25">25</option>
                <option value="50">50</option>
                <option value="100">100</option>
              </select>
            </div>
          </div>

          {/* Right: Page Navigation Buttons */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <button
                type="button"
                onClick={() => handlePageChange(1)}
                disabled={safePage <= 1}
                className="btn btn-secondary btn-sm"
                style={{ height: '28px', width: '28px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                title="First Page"
              >
                <ChevronsLeft size={14} />
              </button>
              <button
                type="button"
                onClick={() => handlePageChange(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                className="btn btn-secondary btn-sm"
                style={{ height: '28px', width: '28px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                title="Previous Page"
              >
                <ChevronLeft size={14} />
              </button>

              <span style={{ margin: '0 6px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Page <strong style={{ color: 'var(--text-primary)' }}>{safePage}</strong> of{' '}
                <strong style={{ color: 'var(--text-primary)' }}>{totalPages}</strong>
              </span>

              <button
                type="button"
                onClick={() => handlePageChange(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                className="btn btn-secondary btn-sm"
                style={{ height: '28px', width: '28px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                title="Next Page"
              >
                <ChevronRight size={14} />
              </button>
              <button
                type="button"
                onClick={() => handlePageChange(totalPages)}
                disabled={safePage >= totalPages}
                className="btn btn-secondary btn-sm"
                style={{ height: '28px', width: '28px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                title="Last Page"
              >
                <ChevronsRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Floating Action Bar (Draggable from Right to Left, Snaps Smoothly to Left / Right Edge) */}
      <div
        ref={floatingBarRef}
        className={`inv-floating-bar ${isEditMode ? 'inv-floating-bar-editing' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: 'fixed',
          bottom: '24px',
          left: dockSide === 'left' ? '24px' : 'auto',
          right: dockSide === 'right' ? '24px' : 'auto',
          zIndex: 1000,
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          userSelect: 'none',
          touchAction: 'none',
          willChange: 'transform',
        }}
      >
        {/* Subtle Drag Grip Handle */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '22px',
            height: '36px',
            borderRadius: 'var(--radius-pill)',
            background: 'rgba(255, 255, 255, 0.07)',
            border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))',
            cursor: 'grab',
            color: 'var(--text-muted, #94a3b8)',
            flexShrink: 0,
          }}
          title="Drag to dock on Left or Right"
        >
          <GripVertical size={14} />
        </div>
        {/* Bulk Delete Button when items are selected in Edit Mode */}
        {isEditMode && selectedItemIds.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (justDraggedRef.current) return;
              handleBulkDelete();
            }}
            disabled={deletingBulk}
            className="btn btn-primary inv-floating-btn"
            style={{
              background: 'var(--color-danger)',
              borderColor: 'var(--color-danger)',
              borderRadius: 'var(--radius-pill)',
              boxShadow: '0 8px 24px rgba(239, 68, 68, 0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 800,
              padding: '10px 18px',
              fontSize: '0.88rem',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Trash2 size={16} className="inv-float-icon" />
            <span className="inv-btn-text-full">{deletingBulk ? 'Deleting...' : `Delete Selected (${selectedItemIds.length})`}</span>
            <span className="inv-btn-text-mobile">{deletingBulk ? 'Del...' : `Del (${selectedItemIds.length})`}</span>
          </button>
        )}

        {/* Bulk Change Fields Button when items are selected in Edit Mode */}
        {isEditMode && selectedItemIds.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (justDraggedRef.current) return;
              setIsBulkEditModalOpen(true);
            }}
            className="btn inv-floating-btn"
            style={{
              background: 'linear-gradient(135deg, #3B82F6 0%, #1D4ED8 100%)',
              color: '#ffffff',
              border: 'none',
              borderRadius: 'var(--radius-pill)',
              boxShadow: '0 8px 24px rgba(59, 130, 246, 0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 800,
              padding: '10px 18px',
              fontSize: '0.88rem',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
            title="Bulk change dropdowns, prices, suppliers, sections for selected products"
          >
            <Edit3 size={16} className="inv-float-icon" />
            <span className="inv-btn-text-full">Bulk Change ({selectedItemIds.length})</span>
            <span className="inv-btn-text-mobile">Bulk ({selectedItemIds.length})</span>
          </button>
        )}

        {/* AI Product Generator Button when in Edit Mode */}
        {isEditMode && (
          <button
            type="button"
            onClick={handleOpenAILaunchModal}
            disabled={generatingAI}
            className="btn inv-floating-btn"
            style={{
              background: 'var(--brand-primary)',
              color: '#ffffff',
              border: 'none',
              borderRadius: 'var(--radius-pill)',
              boxShadow: '0 8px 24px var(--brand-ruby-glow, rgba(197, 34, 36, 0.45))',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 800,
              padding: '10px 18px',
              fontSize: '0.88rem',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
            title="Launch AI Studio to generate names and descriptions using Local Vision AI"
          >
            <Sparkles size={16} className={`inv-float-icon ${generatingAI ? 'animate-spin' : ''}`} />
            <span className="inv-btn-text-full">
              {generatingAI
                ? 'Starting AI...'
                : selectedItemIds.length > 0
                ? `AI Studio (${selectedItemIds.length})`
                : 'AI Studio'}
            </span>
            <span className="inv-btn-text-mobile">
              {generatingAI
                ? 'AI...'
                : selectedItemIds.length > 0
                ? `AI (${selectedItemIds.length})`
                : 'AI Studio'}
            </span>
          </button>
        )}

        {/* Save Edits Button when in Edit Mode */}
        {isEditMode && (
          <button
            type="button"
            onClick={() => {
              if (justDraggedRef.current) return;
              handleSaveAllEdits();
            }}
            disabled={savingEdits}
            className="btn btn-primary inv-floating-btn"
            style={{
              background: '#10B981',
              borderColor: '#10B981',
              borderRadius: 'var(--radius-pill)',
              boxShadow: '0 8px 24px rgba(16, 185, 129, 0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: 800,
              padding: '10px 18px',
              fontSize: '0.88rem',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Check size={16} className="inv-float-icon" />
            <span className="inv-btn-text-full">{savingEdits ? 'Saving Changes...' : 'Save Changes'}</span>
            <span className="inv-btn-text-mobile">{savingEdits ? 'Saving...' : 'Save'}</span>
          </button>
        )}

        {/* Floating Edit Mode Toggle Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (justDraggedRef.current) return;
            setIsEditMode((prev) => !prev);
          }}
          className={`btn ${isEditMode ? 'btn-secondary' : 'btn-primary'} inv-floating-btn`}
          style={{
            borderRadius: 'var(--radius-pill)',
            boxShadow: '0 8px 28px rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontWeight: 800,
            padding: '11px 20px',
            fontSize: '0.9rem',
            border: isEditMode ? '2px solid var(--brand-primary)' : 'none',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
          title="Toggle Inline Table Edit Mode"
        >
          {isEditMode ? (
            <>
              <X size={16} className="inv-float-icon" style={{ color: 'var(--brand-primary)' }} />
              <span className="inv-btn-text-full">Edit Mode: <strong>ON</strong> (Cancel)</span>
              <span className="inv-btn-text-mobile">Cancel</span>
            </>
          ) : (
            <>
              <Edit3 size={16} className="inv-float-icon" />
              <span className="inv-btn-text-full">Edit Mode (Inline)</span>
              <span className="inv-btn-text-mobile">Edit</span>
            </>
          )}
        </button>
      </div>

      {/* Floating Subcategory Picker Popover (Matches Add Item Design & Grouping) */}
      <SubcategoryPickerPopover
        isOpen={Boolean(subcatPickerAnchor)}
        anchorEl={subcatPickerAnchor?.anchorEl}
        anchorRect={subcatPickerAnchor?.anchorRect}
        categories={categories}
        subcategories={subcategories}
        selectedIds={subcatPickerAnchor ? (editBuffer[subcatPickerAnchor.itemId]?.subcategory_ids || []) : []}
        primaryId={subcatPickerAnchor ? (editBuffer[subcatPickerAnchor.itemId]?.primary_subcategory_id || null) : null}
        onChangePrimary={(subcatId) => {
          if (subcatPickerAnchor) {
            setItemPrimarySubcategory(subcatPickerAnchor.itemId, subcatId);
          }
        }}
        onToggle={(subcatId) => {
          if (subcatPickerAnchor) {
            toggleSubcategory(subcatPickerAnchor.itemId, subcatId);
          }
        }}
        onClear={() => {
          if (subcatPickerAnchor) {
            setDirtyItemIds((prev) => {
              const next = new Set(prev);
              next.add(subcatPickerAnchor.itemId);
              return next;
            });
            setEditBuffer((prev) => ({
              ...prev,
              [subcatPickerAnchor.itemId]: {
                ...(prev[subcatPickerAnchor.itemId] || {}),
                subcategory_ids: [],
                primary_subcategory_id: null,
              },
            }));
          }
        }}
        onClose={() => setSubcatPickerAnchor(null)}
      />

      {/* Floating Read-Only Subcategories Viewer Dropdown */}
      <SubcategoryViewerDropdown
        isOpen={Boolean(activeSubcatViewer)}
        anchorEl={activeSubcatViewer?.anchorEl}
        anchorRect={activeSubcatViewer?.anchorRect}
        itemName={activeSubcatViewer?.itemName}
        primarySubcat={activeSubcatViewer?.primarySubcat}
        subcategories={activeSubcatViewer?.allSubcategories || []}
        onClose={() => setActiveSubcatViewer(null)}
      />

      {/* FULL-SIZE IMAGE LIGHTBOX MODAL (Rendered into document.body portal with high z-index) */}
      {lightboxImage && createPortal(
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.94)',
            backdropFilter: 'blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999999,
            padding: '24px',
            animation: 'fadeIn 0.15s ease',
          }}
          onClick={() => setLightboxImage(null)}
        >
          <div
            style={{
              position: 'relative',
              maxWidth: '92vw',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '14px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close Button */}
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              style={{
                position: 'absolute',
                top: '-46px',
                right: '0',
                background: 'rgba(255, 255, 255, 0.12)',
                border: '1px solid rgba(255, 255, 255, 0.25)',
                color: '#ffffff',
                borderRadius: 'var(--radius-pill)',
                width: '38px',
                height: '38px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(239, 68, 68, 0.85)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'rgba(255, 255, 255, 0.12)')}
              title="Close image view (Esc)"
            >
              <X size={20} />
            </button>

            {/* High-Res Image Display */}
            <div
              style={{
                borderRadius: '16px',
                overflow: 'hidden',
                background: '#07090E',
                boxShadow: '0 24px 60px rgba(0, 0, 0, 0.85)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                maxHeight: '76vh',
                maxWidth: '85vw',
              }}
            >
              <img
                src={lightboxImage.src}
                alt={lightboxImage.name || 'Product Image'}
                style={{
                  width: 'auto',
                  height: 'auto',
                  maxWidth: '100%',
                  maxHeight: '76vh',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            </div>

            {/* Image Details Banner */}
            {(lightboxImage.name || lightboxImage.uid) && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  padding: '8px 20px',
                  borderRadius: 'var(--radius-pill)',
                  background: 'rgba(22, 27, 44, 0.85)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  backdropFilter: 'blur(8px)',
                }}
              >
                {lightboxImage.name && (
                  <span style={{ fontWeight: 800, color: '#ffffff', fontSize: '1.05rem' }}>
                    {lightboxImage.name}
                  </span>
                )}
                {lightboxImage.uid && (
                  <span
                    style={{
                      fontFamily: 'monospace',
                      fontWeight: 800,
                      color: 'var(--brand-primary)',
                      fontSize: '0.95rem',
                      background: 'rgba(218, 41, 28, 0.15)',
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    UID: {lightboxImage.uid}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {/* AI Error Dialog Window Modal */}
      {aiErrorDialogMessage && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.78)',
            backdropFilter: 'blur(8px)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            animation: 'fadeIn 0.15s ease',
          }}
          onClick={() => setAiErrorDialogMessage(null)}
        >
          <div
            style={{
              background: 'var(--bg-surface-solid, #161B2C)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              borderRadius: '20px',
              padding: '28px',
              maxWidth: '520px',
              width: '100%',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.8), 0 0 30px rgba(239, 68, 68, 0.2)',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
              color: 'var(--text-primary, #ffffff)',
              fontFamily: 'var(--font-sans, system-ui, sans-serif)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
              <div
                style={{
                  width: '46px',
                  height: '46px',
                  borderRadius: '12px',
                  background: 'rgba(239, 68, 68, 0.15)',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  color: '#ef4444',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <AlertTriangle size={24} />
              </div>
              <div style={{ flex: 1 }}>
                <h3 style={{ margin: '0 0 6px 0', fontSize: '1.15rem', fontWeight: 800, color: '#f87171' }}>
                  AI Description Service Notice
                </h3>
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary, #cbd5e1)', lineHeight: 1.5 }}>
                  {aiErrorDialogMessage}
                </p>
              </div>
            </div>

            <div
              style={{
                background: 'rgba(0,0,0,0.3)',
                padding: '12px 14px',
                borderRadius: '10px',
                border: '1px solid var(--border-subtle)',
                fontSize: '0.78rem',
                color: 'var(--text-muted, #94a3b8)',
                lineHeight: 1.4,
              }}
            >
              💡 <strong>Note:</strong> Product catalog descriptions and names are processed by the local Vision AI worker. If the local Vision worker is offline, jobs remain safely pending in the queue.
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setAiErrorDialogMessage(null)}
                className="btn btn-primary"
                style={{
                  borderRadius: 'var(--radius-pill)',
                  padding: '9px 24px',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  background: '#EF4444',
                  borderColor: '#EF4444',
                  cursor: 'pointer',
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Broken / Damaged Item Reporting Modal */}
      {brokenItemTarget && (
        <BrokenItemModal
          item={brokenItemTarget}
          currentUser={currentUser}
          sections={sections}
          onClose={() => setBrokenItemTarget(null)}
          onSuccess={() => {
            onItemsChanged?.();
          }}
        />
      )}

      {/* BULK EDIT FIELDS MODAL (NORMAL INVENTORY EDIT MODE) */}
      <BulkEditModal
        isOpen={isBulkEditModalOpen}
        onClose={() => setIsBulkEditModalOpen(false)}
        selectedCount={selectedItemIds.length}
        isEditMode={true}
        sections={sections}
        suppliers={suppliers}
        subcategories={subcategories}
        hsnCodes={hsnCodes}
        isSectionRestricted={isSectionRestricted}
        onConfirmChanges={({ changes, changesDesc, count }) => {
          setIsBulkEditModalOpen(false);
          setBulkEditConfirmData({
            changes,
            changesDesc,
            count,
            targetIds: [...selectedItemIds],
          });
        }}
      />

      {/* BULK EDIT CONFIRMATION DIALOG (NORMAL INVENTORY EDIT MODE) */}
      <BulkConfirmModal
        isOpen={Boolean(bulkEditConfirmData)}
        onClose={() => setBulkEditConfirmData(null)}
        confirmData={bulkEditConfirmData}
        onConfirm={(changes) => {
          handleApplyBulkChangesToInventory(changes);
        }}
      />

      {/* AI CATALOG STUDIO LAUNCH MODAL */}
      <AIGenerateLaunchModal
        isOpen={isAiLaunchModalOpen}
        onClose={() => setIsAiLaunchModalOpen(false)}
        items={aiLaunchTargetItems}
        onConfirm={handleConfirmAILaunch}
        loading={generatingAI}
      />

      {/* ACTIVE DEAL CONFIRMATION POPUP FOR INLINE EDIT MODE (SINGLE OR MULTI-PRODUCT) */}
      {dealPriceConfirmBatch && (
        <div className="modal-overlay" style={{ zIndex: 9999 }} onClick={() => setDealPriceConfirmBatch(null)}>
          <div
            className="modal-content"
            style={{
              maxWidth: '520px',
              width: '100%',
              padding: 0,
              overflow: 'hidden',
              border: '1px solid var(--border-color)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div
              style={{
                padding: '18px 24px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'rgba(245, 158, 11, 0.08)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: 'var(--radius-md)',
                    background: 'rgba(245, 158, 11, 0.18)',
                    color: '#D97706',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <AlertTriangle size={20} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.05rem', margin: 0, fontWeight: 700, color: 'var(--text-primary)' }}>
                    Active Deal Price Alert
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#D97706', margin: '2px 0 0 0', fontWeight: 600 }}>
                    {dealPriceConfirmBatch.dealConflicts.length === 1
                      ? '1 product has an active Deal of the Day promotion'
                      : `${dealPriceConfirmBatch.dealConflicts.length} products have active Deal of the Day promotions`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDealPriceConfirmBatch(null)}
                className="btn btn-secondary btn-icon"
                style={{ width: '30px', height: '30px', padding: 0 }}
              >
                <X size={15} />
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: '20px 24px' }}>
              <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '16px', lineHeight: 1.5 }}>
                You modified the base price of item(s) currently featured in <strong style={{ color: 'var(--text-primary)' }}>Deals of the Day</strong>:
              </p>

              <div
                style={{
                  maxHeight: '220px',
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  marginBottom: '16px',
                  paddingRight: '4px',
                }}
              >
                {dealPriceConfirmBatch.dealConflicts.map((c) => (
                  <div
                    key={c.item.id}
                    style={{
                      background: 'var(--bg-surface-hover)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                      padding: '12px 14px',
                      fontSize: '0.82rem',
                    }}
                  >
                    <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '6px' }}>
                      {c.item.name}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', marginBottom: '4px' }}>
                      <span>Active Deal Promo Price:</span>
                      <span style={{ fontWeight: 700, color: '#059669' }}>₹{c.deal.deal_selling_price}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', marginBottom: '6px' }}>
                      <span>Pre-deal Normal Price:</span>
                      <span>₹{c.deal.original_selling_price}</span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        paddingTop: '6px',
                        borderTop: '1px dashed var(--border-subtle)',
                        fontWeight: 600,
                      }}
                    >
                      <span style={{ color: '#D97706' }}>New Standard Reversion Price:</span>
                      <span style={{ color: '#D97706', fontWeight: 700 }}>₹{c.newSellingPrice}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--text-muted)',
                  lineHeight: 1.5,
                  background: 'rgba(245, 158, 11, 0.06)',
                  border: '1px solid rgba(245, 158, 11, 0.15)',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                💡 <strong>How it works:</strong> The active promotional deal price remains untouched in the store and POS while the deal runs. When the deal ends, the item will automatically revert to your new standard base price.
              </div>
            </div>

            {/* Footer */}
            <div
              style={{
                padding: '14px 24px',
                borderTop: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface-hover)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: '10px',
              }}
            >
              <button
                type="button"
                onClick={() => setDealPriceConfirmBatch(null)}
                className="btn btn-secondary"
                style={{ padding: '8px 16px', fontSize: '0.85rem' }}
              >
                Cancel Edits
              </button>
              <button
                type="button"
                onClick={async () => {
                  const batchToRun = dealPriceConfirmBatch.itemsToSave;
                  setDealPriceConfirmBatch(null);
                  await executeCommitAllEdits(batchToRun);
                }}
                className="btn btn-primary"
                style={{
                  background: 'linear-gradient(135deg, #D97706 0%, #B45309 100%)',
                  borderColor: '#B45309',
                  padding: '8px 18px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                }}
              >
                Confirm &amp; Save All
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
