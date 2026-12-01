import json
import re
from decimal import Decimal
from django.utils import timezone
from django.utils.dateparse import parse_datetime, parse_date
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt
from django.http import HttpResponse, Http404
from django.db import transaction
from django.db.models import Q, Sum, F, Count, Avg


def parse_filter_datetime(val_str):
    if not val_str:
        return None
    try:
        val_str = str(val_str).strip()
        dt = parse_datetime(val_str)
        if dt:
            if timezone.is_naive(dt):
                return timezone.make_aware(dt, timezone.get_current_timezone())
            return dt
        d = parse_date(val_str)
        if d:
            naive_dt = timezone.datetime.combine(d, timezone.datetime.min.time())
            return timezone.make_aware(naive_dt, timezone.get_current_timezone())
    except Exception:
        pass
    return None



from rest_framework import viewsets, status
from rest_framework.views import APIView
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser

from .dashboard_services import (
    get_dashboard_analytics,
    get_product_analytics,
    get_expiry_analytics,
    get_product_peer_rankings,
)

from .models import (
    Store,
    Category,
    SubCategory,
    Item,
    StockMovement,
    ItemImage,
    Customer,
    SaleOrder,
    SaleOrderItem,
    OrderPaymentTransaction,
    VIPCardTransaction,
    CounterPayout,
    DailyRegisterShift,
    SaleOrderEditLog,
    ItemVariant,
    Supplier,
    Section,
    HsnCode,
    AIDescriptionBatchJob,
    BrokenItemReport,
    SupplierOrder,
    SupplierOrderItem,
    SupplierOrderAttachment,
    SupplierLedgerEntry,
)
from .serializers import (
    StoreSerializer,
    CategorySerializer,
    SubCategorySerializer,
    SupplierSerializer,
    SectionSerializer,
    HsnCodeSerializer,
    HsnCodeNestedSerializer,
    ItemSerializer,
    ItemCreateUpdateSerializer,
    ItemImageSerializer,
    StockMovementSerializer,
    StockAdjustmentSerializer,
    CustomerSerializer,
    SaleOrderSerializer,
    SaleOrderItemSerializer,
    CheckoutSerializer,
    VIPCardAssignSerializer,
    VIPCardRechargeSerializer,
    VIPCardTransactionSerializer,
    CounterPayoutSerializer,
    DailyRegisterShiftSerializer,
    ProcessReturnSerializer,
    AIDescriptionBatchJobSerializer,
    AIStudioItemSerializer,
    BrokenItemReportSerializer,
    OrderCustomerUpdateSerializer,
    generate_next_return_number,
    generate_next_payout_number,
    SupplierOrderSerializer,
    SupplierOrderItemSerializer,
    SupplierOrderAttachmentSerializer,
    SupplierLedgerEntrySerializer,
)
from .services import (
    adjust_stock,
    generate_barcode_image,
    convert_image_to_webp,
    create_product_variant,
    get_item_variants,
    preview_expired_stock,
    write_off_expired_stock,
    report_broken_item,
)
from .ai_service import (
    extract_products_from_bill,
    test_gemini_api_key,
    get_configured_gemini_api_keys,
)
from .vision_worker_service import (
    claim_next_vision_job,
    complete_vision_job,
    enqueue_bulk_catalog_vision_job,
    enqueue_single_catalog_vision_item,
    reclaim_stale_vision_leases,
    sync_batch_job_progress,
    verify_vision_worker_token,
    WAITING_FOR_WORKER_MSG,
)
from staff.services.auth import get_current_staff, ensure_default_store


class StoreViewSet(viewsets.ModelViewSet):
    queryset = Store.objects.all()
    serializer_class = StoreSerializer

    def get_queryset(self):
        # Auto-seed default store if database has no stores yet
        if not Store.objects.exists():
            ensure_default_store()
        return Store.objects.all()

    @action(detail=False, methods=['get', 'post'], url_path='toggle-stakeholders')
    def toggle_stakeholders(self, request):
        """
        Global & store-level toggle for the Stakeholders profit-sharing system.
        GET: returns {'enable_stakeholders': bool, 'stores_count': int}
        POST: toggles enable_stakeholders across all stores (or specific store_id).
              Accepts optional {'enable_stakeholders': bool, 'store_id': int}
        """
        store_id = request.data.get('store_id') or request.query_params.get('store_id')
        target_qs = Store.objects.all()
        if store_id and str(store_id).lower() not in ('all', '', 'null', 'none'):
            try:
                target_qs = target_qs.filter(id=int(store_id))
            except (ValueError, TypeError):
                pass

        if request.method == 'GET':
            first_store = target_qs.filter(is_active=True).first() or target_qs.first()
            is_enabled = getattr(first_store, 'enable_stakeholders', True) if first_store else True
            return Response({
                'enable_stakeholders': is_enabled,
                'stores_count': target_qs.count()
            })

        # POST: Toggle or set explicitly
        req_val = request.data.get('enable_stakeholders')
        if req_val is None:
            req_val = request.data.get('enabled')
        if req_val is None:
            req_val = request.query_params.get('enable_stakeholders') or request.query_params.get('enabled')

        if req_val is not None:
            if isinstance(req_val, str):
                new_val = req_val.strip().lower() in ('true', '1', 'yes', 'on')
            else:
                new_val = bool(req_val)
        else:
            first_store = target_qs.filter(is_active=True).first() or target_qs.first()
            current_val = getattr(first_store, 'enable_stakeholders', True) if first_store else True
            new_val = not current_val

        updated_count = target_qs.update(enable_stakeholders=new_val)
        return Response({
            'success': True,
            'enabled': new_val,
            'enable_stakeholders': new_val,
            'message': f"Stakeholders module {'enabled' if new_val else 'disabled'} successfully across {updated_count} store(s)."
        })



class CategoryViewSet(viewsets.ModelViewSet):
    queryset = Category.objects.prefetch_related('subcategories').all()
    serializer_class = CategorySerializer


class SubCategoryViewSet(viewsets.ModelViewSet):
    queryset = SubCategory.objects.select_related('category').all()
    serializer_class = SubCategorySerializer

    def get_queryset(self):
        qs = super().get_queryset()
        category_id = self.request.query_params.get('category')
        if category_id:
            qs = qs.filter(category_id=category_id)
        return qs


class HsnCodeViewSet(viewsets.ModelViewSet):
    """
    CRUD ViewSet for HSN Codes master directory.
    Provides fast indexed filtering and safe delete checks.
    """
    queryset = HsnCode.objects.all()
    serializer_class = HsnCodeSerializer

    def get_queryset(self):
        qs = super().get_queryset()
        is_active = self.request.query_params.get('is_active')
        if is_active is not None:
            qs = qs.filter(is_active=is_active.lower() in ('true', '1'))
        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(Q(code__icontains=search) | Q(description__icontains=search))
        return qs.order_by('code')

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        item_count = instance.items.count()
        if item_count > 0:
            return Response(
                {
                    "error": f"Cannot delete HSN Code '{instance.code}' because it is assigned to {item_count} product(s). Please reassign those products or deactivate this HSN code instead."
                },
                status=status.HTTP_400_BAD_REQUEST
            )
        return super().destroy(request, *args, **kwargs)


class SupplierViewSet(viewsets.ModelViewSet):
    queryset = Supplier.objects.select_related('store').prefetch_related('items').all()
    serializer_class = SupplierSerializer

    def get_serializer_context(self):
        context = super().get_serializer_context()
        # Precompute supplier metrics map in bulk to avoid N+1 queries during list/retrieve
        try:
            from django.db.models import Sum, F, DecimalField, ExpressionWrapper
            from inventory.models import Item, SaleOrderItem, SupplierOrder, SupplierLedgerEntry
            
            # Map of supplier_id -> metrics dict
            metrics_map = {}

            # 1. Stock values per supplier
            items_qs = Item.objects.filter(supplier__isnull=False)
            store_id = self.request.query_params.get('store')
            if store_id:
                items_qs = items_qs.filter(store_id=store_id)
            
            for item in items_qs.values('supplier_id', 'quantity', 'cost_price', 'selling_price'):
                s_id = item['supplier_id']
                if s_id not in metrics_map:
                    metrics_map[s_id] = {
                        'stock_cost_value': 0.0,
                        'stock_retail_value': 0.0,
                        'items_count': 0,
                        'orders_count': 0,
                        'total_sold_units': 0,
                        'total_sold_revenue': 0.0,
                        'total_cogs_sold': 0.0,
                        'total_profit': 0.0,
                        'profit_margin_pct': 0.0,
                        'total_ordered_amount': 0.0,
                        'total_owed': 0.0,
                    }
                qty = float(item['quantity'] or 0)
                cost = float(item['cost_price'] or 0.0)
                selling = float(item['selling_price'] or cost)
                metrics_map[s_id]['stock_cost_value'] += (qty * cost)
                metrics_map[s_id]['stock_retail_value'] += (qty * selling)
                metrics_map[s_id]['items_count'] += 1

            # 2. Sales per supplier
            sales_qs = SaleOrderItem.objects.filter(item__supplier__isnull=False, is_return=False, sale_order__is_superseded=False).exclude(sale_order__status='cancelled')
            if store_id:
                sales_qs = sales_qs.filter(sale_order__store_id=store_id)
            
            sales_by_supplier = sales_qs.values('item__supplier_id').annotate(
                sold_units=Sum('quantity'),
                sold_revenue=Sum('total_price'),
                cogs=Sum(ExpressionWrapper(F('quantity') * F('unit_cost_price'), output_field=DecimalField(max_digits=14, decimal_places=2)))
            )
            for row in sales_by_supplier:
                s_id = row['item__supplier_id']
                if s_id not in metrics_map:
                    metrics_map[s_id] = {
                        'stock_cost_value': 0.0,
                        'stock_retail_value': 0.0,
                        'items_count': 0,
                        'orders_count': 0,
                        'total_sold_units': 0,
                        'total_sold_revenue': 0.0,
                        'total_cogs_sold': 0.0,
                        'total_profit': 0.0,
                        'profit_margin_pct': 0.0,
                        'total_ordered_amount': 0.0,
                        'total_owed': 0.0,
                    }
                units = int(row['sold_units'] or 0)
                rev = float(row['sold_revenue'] or 0.0)
                cogs = float(row['cogs'] or 0.0)
                profit = rev - cogs
                metrics_map[s_id]['total_sold_units'] = units
                metrics_map[s_id]['total_sold_revenue'] = rev
                metrics_map[s_id]['total_cogs_sold'] = cogs
                metrics_map[s_id]['total_profit'] = profit
                metrics_map[s_id]['profit_margin_pct'] = round((profit / rev * 100), 2) if rev > 0 else 0.0

            # 3. Orders and Owed per supplier
            orders_qs = SupplierOrder.objects.all()
            if store_id:
                orders_qs = orders_qs.filter(store_id=store_id)
            orders_by_sup = orders_qs.values('supplier_id').annotate(
                order_count=Count('id'),
                total_ordered=Sum('total_amount'),
                total_paid=Sum('paid_amount')
            )
            order_data = {}
            for row in orders_by_sup:
                s_id = row['supplier_id']
                order_data[s_id] = {
                    'orders_count': int(row['order_count'] or 0),
                    'total_ordered': float(row['total_ordered'] or 0.0),
                    'total_paid': float(row['total_paid'] or 0.0)
                }

            # 4. Ledger entries per supplier
            ledger_qs = SupplierLedgerEntry.objects.all()
            if store_id:
                ledger_qs = ledger_qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
            
            ledger_by_sup = ledger_qs.values('supplier_id', 'entry_type').annotate(
                total_amount=Sum('amount')
            )
            ledger_data = {}
            for row in ledger_by_sup:
                s_id = row['supplier_id']
                etype = row['entry_type']
                amt = float(row['total_amount'] or 0.0)
                if s_id not in ledger_data:
                    ledger_data[s_id] = {'payment': 0.0, 'credit': 0.0, 'debit': 0.0}
                ledger_data[s_id][etype] = amt

            # Combine order & ledger owed calculation for all known suppliers
            all_s_ids = set(metrics_map.keys()) | set(order_data.keys()) | set(ledger_data.keys())
            for s_id in all_s_ids:
                if s_id not in metrics_map:
                    metrics_map[s_id] = {
                        'stock_cost_value': 0.0,
                        'stock_retail_value': 0.0,
                        'items_count': 0,
                        'orders_count': 0,
                        'total_sold_units': 0,
                        'total_sold_revenue': 0.0,
                        'total_cogs_sold': 0.0,
                        'total_profit': 0.0,
                        'profit_margin_pct': 0.0,
                        'total_ordered_amount': 0.0,
                        'total_owed': 0.0,
                    }
                o_info = order_data.get(s_id, {'orders_count': 0, 'total_ordered': 0.0, 'total_paid': 0.0})
                l_info = ledger_data.get(s_id, {'payment': 0.0, 'credit': 0.0, 'debit': 0.0})
                metrics_map[s_id]['orders_count'] = o_info['orders_count']
                metrics_map[s_id]['total_ordered_amount'] = o_info['total_ordered']
                
                effective_paid = max(l_info['payment'], o_info['total_paid'])
                net_owed = o_info['total_ordered'] + l_info['debit'] - effective_paid - l_info['credit']
                metrics_map[s_id]['total_owed'] = float(net_owed)

            context['supplier_metrics_map'] = metrics_map
        except Exception as e:
            # Fallback gracefully
            pass
        return context

    def get_queryset(self):
        qs = super().get_queryset()
        store_id = self.request.query_params.get('store')
        if store_id:
            qs = qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(
                Q(name__icontains=search) |
                Q(contact_person__icontains=search) |
                Q(phone__icontains=search) |
                Q(city__icontains=search) |
                Q(gst_number__icontains=search)
            )
        is_active = self.request.query_params.get('is_active')
        if is_active is not None:
            qs = qs.filter(is_active=is_active.lower() in ('true', '1'))
        return qs

    @action(detail=True, methods=['get'], url_path='detail-stats')
    def detail_stats(self, request, pk=None):
        supplier = self.get_object()
        store_id = request.query_params.get('store')
        start_date = request.query_params.get('start_date')
        end_date = request.query_params.get('end_date')

        # Filter items
        items_qs = Item.objects.filter(supplier=supplier)
        if store_id:
            items_qs = items_qs.filter(store_id=store_id)
        
        total_items_count = items_qs.count()
        total_units_in_stock = items_qs.aggregate(total=Sum('quantity'))['total'] or 0
        total_stock_value = sum(((it.quantity or 0) * (it.cost_price or Decimal('0.00'))) for it in items_qs)
        total_retail_value = sum(((it.quantity or 0) * (getattr(it, 'selling_price', None) or it.cost_price or Decimal('0.00'))) for it in items_qs)

        # Sales of products from this supplier
        item_ids = list(items_qs.values_list('id', flat=True))
        sale_items_qs = SaleOrderItem.objects.filter(item_id__in=item_ids, sale_order__is_superseded=False).exclude(sale_order__status='cancelled')
        if store_id:
            sale_items_qs = sale_items_qs.filter(sale_order__store_id=store_id)
        if start_date:
            sale_items_qs = sale_items_qs.filter(sale_order__created_at__date__gte=start_date)
        if end_date:
            sale_items_qs = sale_items_qs.filter(sale_order__created_at__date__lte=end_date)
        
        sales_aggregate = sale_items_qs.aggregate(
            total_sold_units=Sum('quantity'),
            total_sold_revenue=Sum('total_price'),
        )
        total_sold_units = sales_aggregate['total_sold_units'] or 0
        total_sold_revenue = float(sales_aggregate['total_sold_revenue'] or Decimal('0.00'))

        # Orders stats
        orders_qs = SupplierOrder.objects.filter(supplier=supplier)
        ledger_qs = SupplierLedgerEntry.objects.filter(supplier=supplier)
        if store_id:
            orders_qs = orders_qs.filter(store_id=store_id)
            ledger_qs = ledger_qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
        
        total_orders_count = orders_qs.count()
        total_ordered_amount = float(orders_qs.aggregate(total=Sum('total_amount'))['total'] or Decimal('0.00'))

        # Total paid = sum of ledger payments (plus credits reduce owed, debits increase owed)
        ledger_payments = ledger_qs.filter(entry_type='payment').aggregate(total=Sum('amount'))['total'] or Decimal('0.00')
        ledger_credits = ledger_qs.filter(entry_type='credit').aggregate(total=Sum('amount'))['total'] or Decimal('0.00')
        ledger_debits = ledger_qs.filter(entry_type='debit').aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

        # Fallback to orders' paid_amount if no ledger entries exist
        order_paid_total = orders_qs.aggregate(total=Sum('paid_amount'))['total'] or Decimal('0.00')
        effective_paid = max(ledger_payments, order_paid_total)

        total_paid_amount = float(effective_paid)
        # Outstanding owed = Ordered amount + Debits - Payments - Credits (negative means advance/overpaid)
        total_owed_amount = float(Decimal(str(total_ordered_amount)) + ledger_debits - effective_paid - ledger_credits)

        unpaid_orders_count = orders_qs.filter(status='unpaid').count()
        partial_orders_count = orders_qs.filter(status='partial').count()
        paid_orders_count = orders_qs.filter(status='paid').count()

        return Response({
            'supplier_id': supplier.id,
            'supplier_name': supplier.name,
            'total_items_count': total_items_count,
            'total_units_in_stock': total_units_in_stock,
            'total_stock_cost_value': float(total_stock_value),
            'total_retail_value': float(total_retail_value),
            'total_sold_units': total_sold_units,
            'total_sold_revenue': total_sold_revenue,
            'total_orders_count': total_orders_count,
            'total_ordered_amount': total_ordered_amount,
            'total_paid_amount': total_paid_amount,
            'total_owed_amount': total_owed_amount,
            'unpaid_orders_count': unpaid_orders_count,
            'partial_orders_count': partial_orders_count,
            'paid_orders_count': paid_orders_count,
        })


class SupplierOrderViewSet(viewsets.ModelViewSet):
    queryset = SupplierOrder.objects.select_related('supplier', 'store', 'recorded_by').prefetch_related('items__item', 'attachments').all()
    serializer_class = SupplierOrderSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_queryset(self):
        qs = super().get_queryset()
        supplier_id = self.request.query_params.get('supplier') or self.request.query_params.get('supplier_id')
        if supplier_id:
            qs = qs.filter(supplier_id=supplier_id)
        store_id = self.request.query_params.get('store')
        if store_id:
            qs = qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
        status_filter = self.request.query_params.get('status')
        if status_filter:
            qs = qs.filter(status=status_filter)
        delivery_status = self.request.query_params.get('delivery_status')
        if delivery_status:
            qs = qs.filter(delivery_status=delivery_status)
        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(
                Q(order_number__icontains=search) |
                Q(title__icontains=search) |
                Q(supplier__name__icontains=search) |
                Q(payment_reference__icontains=search)
            )
        return qs

    def perform_create(self, serializer):
        from .views import get_current_staff
        member = get_current_staff(self.request)
        kwargs = {}
        if member:
            kwargs['recorded_by'] = member
            kwargs['recorded_by_name'] = getattr(member, 'full_name', str(member))
        instance = serializer.save(**kwargs)
        self._handle_attachments(instance)

    def perform_update(self, serializer):
        instance = serializer.save()
        self._handle_attachments(instance)

    def _handle_attachments(self, instance):
        uploaded_files = self.request.FILES.getlist('attachments') or self.request.FILES.getlist('attachments[]')
        for f in uploaded_files:
            file_name = f.name
            file_type = getattr(f, 'content_type', '')
            file_size = getattr(f, 'size', 0)
            SupplierOrderAttachment.objects.create(
                order=instance,
                file=f,
                file_name=file_name,
                file_type=file_type,
                file_size=file_size,
            )

    @action(detail=True, methods=['delete'], url_path='attachments/(?P<attachment_id>[^/.]+)')
    def delete_attachment(self, request, pk=None, attachment_id=None):
        instance = self.get_object()
        att = SupplierOrderAttachment.objects.filter(order=instance, id=attachment_id).first()
        if not att:
            return Response({'detail': 'Attachment not found.'}, status=status.HTTP_404_NOT_FOUND)
        att.delete()
        return Response(SupplierOrderSerializer(instance, context={'request': request}).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='record-payment')
    def record_payment(self, request, pk=None):
        order = self.get_object()
        amount = Decimal(str(request.data.get('amount', 0)))
        payment_method = request.data.get('payment_method', 'cash')
        payment_reference = request.data.get('payment_reference', '')
        notes = request.data.get('notes', '')
        payment_date = request.data.get('payment_date') or timezone.now().date()

        if amount <= Decimal('0.00'):
            return Response({'detail': 'Payment amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)

        order.paid_amount += amount
        order.payment_method = payment_method
        order.payment_reference = payment_reference
        order.payment_date = payment_date
        if notes:
            order.payment_notes = f"{order.payment_notes}\n{notes}".strip()
        order.save()

        # Also create a SupplierLedgerEntry
        from .views import get_current_staff
        member = get_current_staff(request)
        ledger_entry = SupplierLedgerEntry.objects.create(
            supplier=order.supplier,
            order=order,
            store=order.store,
            entry_type='payment',
            title=f"Payment for Order {order.order_number}",
            amount=amount,
            entry_date=payment_date,
            payment_method=payment_method,
            reference=payment_reference,
            notes=notes,
            recorded_by=member if member else None,
            recorded_by_name=getattr(member, 'full_name', '') if member else '',
        )

        return Response({
            'order': SupplierOrderSerializer(order).data,
            'ledger_entry': SupplierLedgerEntrySerializer(ledger_entry).data,
            'message': 'Payment recorded successfully'
        })


class SupplierLedgerEntryViewSet(viewsets.ModelViewSet):
    queryset = SupplierLedgerEntry.objects.select_related('supplier', 'order', 'store', 'recorded_by').all()
    serializer_class = SupplierLedgerEntrySerializer

    def get_queryset(self):
        qs = super().get_queryset()
        supplier_id = self.request.query_params.get('supplier') or self.request.query_params.get('supplier_id')
        if supplier_id:
            qs = qs.filter(supplier_id=supplier_id)
        store_id = self.request.query_params.get('store')
        if store_id:
            qs = qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
        entry_type = self.request.query_params.get('entry_type')
        if entry_type:
            qs = qs.filter(entry_type=entry_type)
        return qs

    def perform_create(self, serializer):
        from .views import get_current_staff
        member = get_current_staff(self.request)
        kwargs = {}
        if member:
            kwargs['recorded_by'] = member
            kwargs['recorded_by_name'] = getattr(member, 'full_name', str(member))
        serializer.save(**kwargs)



class SectionViewSet(viewsets.ModelViewSet):
    queryset = Section.objects.select_related('store').prefetch_related('items', 'staff_members').all()
    serializer_class = SectionSerializer

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if self.action in ['create', 'update', 'partial_update', 'destroy']:
            member = get_current_staff(request)
            if member and not member.is_owner:
                # If member is section-bound or lacks administrative privilege, deny modification
                if member.effective_inventory_scope == 'assigned_section' or not getattr(member.role, 'can_access_staff', False):
                    raise PermissionDenied("Creating, updating, or deleting store sections is restricted to Store Owners and Administrators.")

    def get_queryset(self):
        qs = super().get_queryset()
        store_id = self.request.query_params.get('store') or self.request.query_params.get('store_id')
        if store_id:
            qs = qs.filter(Q(store_id=store_id) | Q(store__isnull=True))
        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(
                Q(name__icontains=search) |
                Q(code__icontains=search) |
                Q(description__icontains=search)
            )
        is_active = self.request.query_params.get('is_active')
        if is_active is not None:
            qs = qs.filter(is_active=is_active.lower() in ('true', '1'))
        return qs


from rest_framework.exceptions import PermissionDenied
from rest_framework.pagination import PageNumberPagination


class OptionalPageNumberPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = 'page_size'
    max_page_size = 500

    def paginate_queryset(self, queryset, request, view=None):
        # Only paginate if 'page' or 'page_size' is explicitly in query params,
        # OR if 'paginate=true' is passed.
        # If neither is present, return None (backward-compatible: returns full list!)
        if 'page' not in request.query_params and 'page_size' not in request.query_params and request.query_params.get('paginate') != 'true':
            return None
        return super().paginate_queryset(queryset, request, view=view)

    def get_paginated_response(self, data):
        return Response({
            'count': self.page.paginator.count,
            'total_pages': self.page.paginator.num_pages,
            'current_page': self.page.number,
            'page_size': self.get_page_size(self.request),
            'next': self.get_next_link(),
            'previous': self.get_previous_link(),
            'results': data
        })


class ItemViewSet(viewsets.ModelViewSet):
    queryset = Item.objects.select_related(
        'store', 'supplier', 'section', 'hsn_code', 'primary_subcategory', 'primary_subcategory__category', 'deal_of_the_day'
    ).prefetch_related(
        'subcategories', 'subcategories__category', 'images', 'design_variants', 'design_variants__image'
    ).all()
    parser_classes = [JSONParser, FormParser, MultiPartParser]
    pagination_class = OptionalPageNumberPagination

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        member = get_current_staff(request)
        if member and not member.role.is_owner:
            allowed = member.role.allowed_modules or []
            # Access to inventory requires inventory or billing modules
            if self.action in ['list', 'retrieve', 'by_uid', 'check_uid', 'barcode_action', 'report_broken']:
                if 'inventory' not in allowed and 'billing' not in allowed:
                    raise PermissionDenied("Your role does not have permission to access the Inventory module.")
            else:
                if 'inventory' not in allowed:
                    raise PermissionDenied("Your role does not have permission to access the Inventory module.")
            if self.action == 'adjust_stock' and not member.role.can_adjust_stock:
                raise PermissionDenied("Your role does not have permission to perform stock adjustments.")

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())

        page = self.paginate_queryset(queryset)
        items = list(page if page is not None else queryset)

        # Batch preload variant groups to eliminate N+1 queries in sibling_variants
        vg_ids = {it.variant_group_id for it in items if getattr(it, 'variant_group_id', None)}
        vg_cache = {}
        if vg_ids:
            all_siblings = (
                Item.objects.filter(variant_group_id__in=vg_ids)
                .prefetch_related('images', 'subcategories', 'design_variants', 'design_variants__image')
                .select_related('supplier')
                .order_by('-is_master_variant', 'id')
            )
            for s in all_siblings:
                if s.variant_group_id not in vg_cache:
                    vg_cache[s.variant_group_id] = []
                prim_img = s.primary_image
                img_url = (
                    request.build_absolute_uri(prim_img.image.url)
                    if (prim_img and prim_img.image and request)
                    else (prim_img.image.url if prim_img and prim_img.image else None)
                )
                vg_cache[s.variant_group_id].append({
                    'id': s.id,
                    'uid': s.uid,
                    'name': s.name,
                    'variant_name': s.variant_name or ('Original' if s.is_master_variant else f"Batch {s.uid}"),
                    'quantity': s.quantity,
                    'cost_price': str(s.cost_price),
                    'selling_price': str(s.selling_price),
                    'mrp': str(s.mrp) if s.mrp else None,
                    'effective_mrp': str(s.effective_mrp),
                    'expiry_date': str(s.expiry_date) if s.expiry_date else None,
                    'weight': str(s.weight) if s.weight is not None else None,
                    'length': str(s.length) if s.length is not None else None,
                    'width': str(s.width) if s.width is not None else None,
                    'height': str(s.height) if s.height is not None else None,
                    'location_section': s.location_section,
                    'supplier_name': s.supplier.name if s.supplier else None,
                    'description': s.description,
                    'needs_new_barcode_printed': s.needs_new_barcode_printed,
                    'subcategories': [{'id': sc.id, 'name': sc.name} for sc in s.subcategories.all()],
                    'is_master_variant': s.is_master_variant,
                    'primary_image_url': img_url,
                    'has_variants': s.has_variants,
                    'design_variants': [
                        {
                            'id': dv.id,
                            'name': dv.name,
                            'quantity': dv.quantity,
                            'image': dv.image_id,
                            'image_url': (
                                request.build_absolute_uri(dv.image.image.url)
                                if (dv.image and dv.image.image and request)
                                else (dv.image.image.url if dv.image and dv.image.image else None)
                            ),
                        }
                        for dv in s.design_variants.all()
                    ],
                })

        context = self.get_serializer_context()
        context['variant_groups_cache'] = vg_cache

        serializer = self.get_serializer(items, many=True, context=context)
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    def get_serializer_class(self):
        if self.action in ['create', 'update', 'partial_update']:
            return ItemCreateUpdateSerializer
        return ItemSerializer

    def perform_create(self, serializer):
        member = get_current_staff(self.request)
        extra = {}
        if member and not member.is_owner:
            if member.store is not None:
                extra['store'] = member.store
            # Enforce Section Inventory Access Control (Phase 3)
            if member.effective_inventory_scope == 'assigned_section':
                if not member.section_id:
                    raise PermissionDenied("Your account is restricted to your assigned section, but no section is currently assigned to you.")
                extra['section'] = member.section
        item = serializer.save(**extra)

        # Auto-order creation when item has a supplier
        try:
            if item.supplier_id:
                batch_key = str(self.request.data.get('batch_key') or '').strip()
                item_qty = int(item.quantity or 1)
                cost = Decimal(str(item.cost_price or '0.00'))
                line_total = cost * item_qty

                target_order = None
                if batch_key:
                    target_order = SupplierOrder.objects.filter(
                        batch_key=batch_key,
                        supplier=item.supplier,
                        status='unpaid'
                    ).first()

                if not target_order:
                    title = f"Order for {item.name}" if not batch_key else f"Batch Order ({timezone.now().strftime('%d %b %Y')})"
                    target_order = SupplierOrder.objects.create(
                        supplier=item.supplier,
                        store=item.store,
                        title=title,
                        total_amount=line_total,
                        paid_amount=Decimal('0.00'),
                        status='unpaid',
                        delivery_status='pending',
                        order_date=timezone.now().date(),
                        batch_key=batch_key,
                        recorded_by=member if member else None,
                        recorded_by_name=getattr(member, 'full_name', '') if member else '',
                    )
                else:
                    target_order.total_amount += line_total
                    target_order.save(update_fields=['total_amount', 'status'])

                SupplierOrderItem.objects.create(
                    order=target_order,
                    item=item,
                    item_name=item.name,
                    item_uid=item.uid or '',
                    quantity=item_qty,
                    cost_price=cost,
                    line_total=line_total,
                )
        except Exception as e:
            # Do not block item creation if auto-order fails
            import logging
            logging.getLogger(__name__).warning("Failed to auto-create supplier order for item %s: %s", getattr(item, 'id', None), e)

    def perform_update(self, serializer):
        member = get_current_staff(self.request)
        extra = {}
        if member and not member.is_owner:
            if member.store is not None:
                extra['store'] = member.store
            # Enforce Section Inventory Access Control (Phase 3)
            if member.effective_inventory_scope == 'assigned_section':
                if not member.section_id:
                    raise PermissionDenied("Your account is restricted to your assigned section, but no section is currently assigned to you.")
                extra['section'] = member.section
        serializer.save(**extra)

    def get_queryset(self):
        qs = super().get_queryset()
        member = get_current_staff(self.request)

        # Enforce store location data isolation:
        # If staff is not an owner and has an assigned store, STRICTLY lock queryset to their store!
        if member and not member.is_owner and member.store is not None:
            qs = qs.filter(store=member.store)
        else:
            # Filter by store if requested (for owners or multi-store managers)
            store_id = self.request.query_params.get('store')
            if store_id:
                qs = qs.filter(store_id=store_id)

        # Enforce Section Inventory Access Control (Phase 3):
        # If staff has assigned_section scope, strictly isolate queryset to items in their assigned section.
        # If no section is assigned yet, return no items to prevent data leaks.
        if member and not member.is_owner:
            if member.effective_inventory_scope == 'assigned_section':
                if member.section_id:
                    qs = qs.filter(section_id=member.section_id)
                else:
                    qs = qs.none()

        # Search parameter (matches name, UID, legacy UID, variant name, description, section, category, subcategory)
        raw_search = self.request.query_params.get('search', '').strip()
        search_query_for_ranking = None
        if raw_search:
            import re
            # Strip AIM symbology headers (e.g. ]C1, ]e0) and surrounding quotes
            search_query = re.sub(r'^\][A-Za-z0-9]{2}', '', raw_search).strip().strip("'\"").strip()
            if search_query:
                search_query_for_ranking = search_query
                has_letters = bool(re.search(r'[a-zA-Z]', search_query))
                words = [w for w in re.split(r'[\s\-_\/]+', search_query) if len(w) >= 1]

                if not has_letters:
                    # Pure numeric or barcode input (e.g. "0000100", "100", "8901234567890")
                    # Match exact UID, zero-padded UID, stripped UID, or starts-with
                    clean_digits = ''.join(c for c in search_query if c.isdigit())
                    num_cond = (
                        Q(uid__iexact=search_query) |
                        Q(legacy_uid__iexact=search_query) |
                        Q(name__icontains=search_query)
                    )
                    if clean_digits:
                        stripped = clean_digits.lstrip('0')
                        if stripped:
                            num_cond |= Q(uid__iexact=stripped) | Q(legacy_uid__iexact=stripped)
                        if len(clean_digits) < 7:
                            padded = clean_digits.zfill(7)
                            num_cond |= Q(uid__iexact=padded) | Q(legacy_uid__iexact=padded)
                        num_cond |= Q(uid__istartswith=clean_digits) | Q(legacy_uid__istartswith=clean_digits)
                    qs = qs.filter(num_cond)
                else:
                    # Text / name / multi-word search (e.g. "milka bar 100", "coke zero", "drift car")
                    clean_alphanum = re.sub(r'[^a-zA-Z0-9]', '', search_query)

                    # 1. Full phrase match across key fields
                    phrase_cond = (
                        Q(name__icontains=search_query) |
                        Q(variant_name__icontains=search_query) |
                        Q(uid__icontains=search_query) |
                        Q(legacy_uid__icontains=search_query) |
                        Q(description__icontains=search_query) |
                        Q(section__name__icontains=search_query) |
                        Q(location_section__icontains=search_query) |
                        Q(subcategories__name__icontains=search_query) |
                        Q(hsn_code__code__icontains=search_query) |
                        Q(hsn_code__description__icontains=search_query)
                    )
                    if clean_alphanum and len(clean_alphanum) >= 3 and clean_alphanum != search_query:
                        phrase_cond |= Q(uid__icontains=clean_alphanum) | Q(legacy_uid__icontains=clean_alphanum)

                    # 2. Multi-word match: EVERY token must match somewhere in the item
                    if len(words) > 1:
                        word_cond = Q()
                        for w in words:
                            word_cond &= (
                                Q(name__icontains=w) |
                                Q(variant_name__icontains=w) |
                                Q(uid__icontains=w) |
                                Q(legacy_uid__icontains=w) |
                                Q(description__icontains=w) |
                                Q(section__name__icontains=w) |
                                Q(location_section__icontains=w) |
                                Q(subcategories__name__icontains=w) |
                                Q(hsn_code__code__icontains=w) |
                                Q(hsn_code__description__icontains=w)
                            )
                        qs = qs.filter(phrase_cond | word_cond)
                    else:
                        qs = qs.filter(phrase_cond)

        # Filter by section
        section_id = self.request.query_params.get('section') or self.request.query_params.get('section_id')
        if section_id:
            if section_id in ('unassigned', 'none', 'null'):
                qs = qs.filter(section__isnull=True)
            else:
                qs = qs.filter(section_id=section_id)

        # Filter by parent category (returns all items in any subcategory under this category)
        category_id = self.request.query_params.get('category')
        if category_id:
            qs = qs.filter(subcategories__category_id=category_id)

        # Filter by specific subcategories (supports single ID, comma-separated IDs, or multiple query params)
        subcategory_param = self.request.query_params.get('subcategories') or self.request.query_params.get('subcategory')
        subcat_list = self.request.query_params.getlist('subcategory') or self.request.query_params.getlist('subcategories')
        all_subcat_ids = set()
        if subcategory_param:
            for s in str(subcategory_param).split(','):
                s_clean = s.strip()
                if s_clean:
                    all_subcat_ids.add(s_clean)
        for s in subcat_list:
            for sub_s in str(s).split(','):
                sub_s_clean = sub_s.strip()
                if sub_s_clean:
                    all_subcat_ids.add(sub_s_clean)

        if all_subcat_ids:
            qs = qs.filter(subcategories__id__in=list(all_subcat_ids)).distinct()

        # Filter by source (new / legacy)
        source = self.request.query_params.get('source')
        if source:
            qs = qs.filter(source=source)

        # Filter by needs_new_barcode_printed
        needs_barcode = self.request.query_params.get('needs_new_barcode_printed')
        if needs_barcode is not None:
            val = needs_barcode.lower() in ('true', '1')
            qs = qs.filter(needs_new_barcode_printed=val)

        # Filter by stock status / level (custom operators or preset)
        stock_status = self.request.query_params.get('stock_status')
        if stock_status == 'out':
            qs = qs.filter(quantity__lte=0)
        elif stock_status == 'low':
            qs = qs.filter(quantity__gt=0, quantity__lte=5)
        elif stock_status == 'in_stock':
            qs = qs.filter(quantity__gt=0)

        min_stock = self.request.query_params.get('min_stock')
        max_stock = self.request.query_params.get('max_stock')
        if min_stock is not None and min_stock.strip() != '':
            try:
                qs = qs.filter(quantity__gte=int(min_stock))
            except (ValueError, TypeError):
                pass
        if max_stock is not None and max_stock.strip() != '':
            try:
                qs = qs.filter(quantity__lte=int(max_stock))
            except (ValueError, TypeError):
                pass

        # Filter by image presence
        has_no_image = self.request.query_params.get('has_no_image')
        has_image = self.request.query_params.get('has_image')
        if has_no_image is not None and has_no_image.lower() in ('true', '1'):
            qs = qs.filter(images__isnull=True)
        elif has_image is not None and has_image.lower() in ('true', '1'):
            qs = qs.filter(images__isnull=False).distinct()

        # Filter by subcategory presence
        has_no_subcategory = self.request.query_params.get('has_no_subcategory')
        has_subcategory = self.request.query_params.get('has_subcategory')
        if has_no_subcategory is not None and has_no_subcategory.lower() in ('true', '1'):
            qs = qs.filter(subcategories__isnull=True)
        elif has_subcategory is not None and has_subcategory.lower() in ('true', '1'):
            qs = qs.filter(subcategories__isnull=False).distinct()

        # Filter by supplier
        supplier_id = self.request.query_params.get('supplier')
        if supplier_id:
            qs = qs.filter(supplier_id=supplier_id)

        # Filter by supplier presence
        has_no_supplier = self.request.query_params.get('has_no_supplier')
        has_supplier = self.request.query_params.get('has_supplier')
        if has_no_supplier is not None and has_no_supplier.lower() in ('true', '1'):
            qs = qs.filter(supplier__isnull=True)
        elif has_supplier is not None and has_supplier.lower() in ('true', '1'):
            qs = qs.filter(supplier__isnull=False)

        # Filter by section presence
        has_no_section = self.request.query_params.get('has_no_section')
        has_section = self.request.query_params.get('has_section')
        if has_no_section is not None and has_no_section.lower() in ('true', '1'):
            qs = qs.filter(section__isnull=True)
        elif has_section is not None and has_section.lower() in ('true', '1'):
            qs = qs.filter(section__isnull=False)

        # Filter by weight presence
        has_no_weight = self.request.query_params.get('has_no_weight')
        has_weight = self.request.query_params.get('has_weight')
        if has_no_weight is not None and has_no_weight.lower() in ('true', '1'):
            qs = qs.filter(Q(weight__isnull=True) | Q(weight__lte=0))
        elif has_weight is not None and has_weight.lower() in ('true', '1'):
            qs = qs.filter(weight__isnull=False, weight__gt=0)

        # Filter by volume / dimensions presence
        has_no_volume = self.request.query_params.get('has_no_volume')
        has_volume = self.request.query_params.get('has_volume')
        if has_no_volume is not None and has_no_volume.lower() in ('true', '1'):
            qs = qs.filter(
                Q(length__isnull=True) | Q(length__lte=0) |
                Q(width__isnull=True) | Q(width__lte=0) |
                Q(height__isnull=True) | Q(height__lte=0)
            )
        elif has_volume is not None and has_volume.lower() in ('true', '1'):
            qs = qs.filter(
                length__isnull=False, length__gt=0,
                width__isnull=False, width__gt=0,
                height__isnull=False, height__gt=0
            )

        # Filter by HSN
        hsn_code_id = self.request.query_params.get('hsn_code')
        if hsn_code_id:
            qs = qs.filter(hsn_code_id=hsn_code_id)

        # Filter by HSN presence
        has_no_hsn = self.request.query_params.get('has_no_hsn')
        has_hsn = self.request.query_params.get('has_hsn')
        if has_no_hsn is not None and has_no_hsn.lower() in ('true', '1'):
            qs = qs.filter(hsn_code__isnull=True)
        elif has_hsn is not None and has_hsn.lower() in ('true', '1'):
            qs = qs.filter(hsn_code__isnull=False)

        # Filter by Colour/Design Variants presence
        has_no_variants = self.request.query_params.get('has_no_variants')
        has_variants = self.request.query_params.get('has_variants')
        if has_no_variants is not None and has_no_variants.lower() in ('true', '1'):
            qs = qs.filter(Q(has_variants=False) | Q(has_variants__isnull=True))
        elif has_variants is not None and has_variants.lower() in ('true', '1'):
            qs = qs.filter(has_variants=True)

        # Sorting parameter (matches frontend sortBy options)
        ordering = self.request.query_params.get('ordering') or self.request.query_params.get('sort')
        sort_map = {
            'name_asc': ['name'],
            'name_desc': ['-name'],
            'selling_price': ['selling_price', 'id'],
            'selling_price_asc': ['selling_price', 'id'],
            'selling_price_desc': ['-selling_price', 'id'],
            'stock': ['-quantity', 'id'],
            'stock_desc': ['-quantity', 'id'],
            'stock_asc': ['quantity', 'id'],
        }

        if search_query_for_ranking:
            from django.db.models import Case, When, Value, IntegerField
            clean_digits_rank = ''.join(c for c in search_query_for_ranking if c.isdigit())
            padded_rank = clean_digits_rank.zfill(7) if (clean_digits_rank and len(clean_digits_rank) < 7) else None
            stripped_rank = clean_digits_rank.lstrip('0') if clean_digits_rank else None
            has_letters_rank = bool(re.search(r'[a-zA-Z]', search_query_for_ranking))

            relevance_whens = [
                When(Q(uid__iexact=search_query_for_ranking) | Q(legacy_uid__iexact=search_query_for_ranking), then=Value(100)),
            ]
            if not has_letters_rank:
                if padded_rank:
                    relevance_whens.append(When(Q(uid__iexact=padded_rank) | Q(legacy_uid__iexact=padded_rank), then=Value(100)))
                if stripped_rank:
                    relevance_whens.append(When(Q(uid__iexact=stripped_rank) | Q(legacy_uid__iexact=stripped_rank), then=Value(100)))

            relevance_whens.extend([
                When(name__iexact=search_query_for_ranking, then=Value(90)),
                When(name__istartswith=search_query_for_ranking, then=Value(80)),
                When(name__icontains=search_query_for_ranking, then=Value(70)),
                When(variant_name__icontains=search_query_for_ranking, then=Value(60)),
                When(uid__istartswith=search_query_for_ranking, then=Value(50)),
                When(description__icontains=search_query_for_ranking, then=Value(40)),
            ])
            qs = qs.annotate(
                search_rank=Case(*relevance_whens, default=Value(10), output_field=IntegerField())
            )
            if ordering and ordering in sort_map:
                qs = qs.order_by('-search_rank', *sort_map[ordering])
            elif ordering and ordering.lstrip('-') in ('name', 'selling_price', 'cost_price', 'quantity', 'created_at', 'uid'):
                qs = qs.order_by('-search_rank', ordering)
            else:
                qs = qs.order_by('-search_rank', '-id')
        elif ordering:
            if ordering in sort_map:
                qs = qs.order_by(*sort_map[ordering])
            elif ordering.lstrip('-') in ('name', 'selling_price', 'cost_price', 'quantity', 'created_at', 'uid'):
                qs = qs.order_by(ordering)

        return qs.distinct()

    @action(detail=False, methods=['get'], url_path='stats')
    def stats_action(self, request):
        """Ultra-fast (5ms) aggregate summary statistics for the inventory top banner."""
        from django.db.models import Sum, Count, Q, F
        from django.utils import timezone
        from decimal import Decimal

        # Base filtered queryset according to staff role and current filters
        qs = self.filter_queryset(self.get_queryset())
        today = timezone.now().date()

        agg = qs.aggregate(
            total_items=Count('id'),
            total_quantity=Sum('quantity'),
            low_stock=Count('id', filter=Q(quantity__gt=0, quantity__lte=5)),
            out_of_stock=Count('id', filter=Q(quantity__lte=0)),
            needs_barcode=Count('id', filter=Q(needs_new_barcode_printed=True)),
            expired_count=Count('id', filter=Q(expiry_date__isnull=False, expiry_date__lte=today, quantity__gt=0)),
            total_cost_val=Sum(
                F('quantity') * F('cost_price'),
                filter=Q(quantity__gt=0, cost_price__isnull=False)
            ),
            total_selling_val=Sum(
                F('quantity') * F('selling_price'),
                filter=Q(quantity__gt=0, selling_price__isnull=False)
            ),
        )

        cost_val = float(round(agg['total_cost_val'] or Decimal('0.00'), 2))
        selling_val = float(round(agg['total_selling_val'] or Decimal('0.00'), 2))
        potential_profit = float(round(Decimal(str(selling_val)) - Decimal(str(cost_val)), 2))

        return Response({
            'total_items': agg['total_items'] or 0,
            'total_quantity': agg['total_quantity'] or 0,
            'low_stock_count': agg['low_stock'] or 0,
            'out_of_stock_count': agg['out_of_stock'] or 0,
            'needs_barcode_count': agg['needs_barcode'] or 0,
            'expired_count': agg['expired_count'] or 0,
            'total_stock_value': cost_val,
            'total_cost_value': cost_val,
            'total_selling_value': selling_val,
            'potential_revenue': selling_val,
            'potential_profit': potential_profit,
        })

    @action(detail=True, methods=['post'], url_path='adjust-stock')
    def adjust_stock_action(self, request, pk=None):
        """Perform a stock addition or deduction through the ledger, with optional restock supplier/price sync."""
        item = self.get_object()
        serializer = StockAdjustmentSerializer(data=request.data, context={'request': request, 'item': item})
        serializer.is_valid(raise_exception=True)

        change = serializer.validated_data['change']
        reason = serializer.validated_data['reason']
        note = serializer.validated_data.get('note', '')
        var_adjs = serializer.validated_data.get('variant_adjustments', [])

        staff = get_current_staff(request)

        with transaction.atomic():
            movement = adjust_stock(
                item=item,
                change=change,
                reason=reason,
                note=note,
                performed_by=staff
            )

            if item.has_variants and var_adjs:
                for va in var_adjs:
                    v_id = va.get('variant_id') or va.get('id')
                    v_chg = int(va.get('change') or 0)
                    if v_id and v_chg != 0:
                        v_obj = ItemVariant.objects.filter(id=v_id, item=item).first()
                        if v_obj:
                            v_obj.quantity = max(0, v_obj.quantity + v_chg)
                            v_obj.save(update_fields=['quantity', 'updated_at'])

            # Optional price / supplier updates when restocking from Add Item form
            update_fields = []
            for num_field in ('cost_price', 'selling_price', 'mrp'):
                raw_val = request.data.get(num_field)
                if raw_val is not None and raw_val != '':
                    try:
                        setattr(item, num_field, Decimal(str(raw_val)).quantize(Decimal('0.01')))
                        update_fields.append(num_field)
                    except Exception:
                        pass

            supplier_id_param = request.data.get('supplier_id')
            if supplier_id_param is not None and str(supplier_id_param).strip() != '':
                try:
                    sup_obj = Supplier.objects.filter(pk=int(supplier_id_param)).first()
                    if sup_obj and item.supplier_id != sup_obj.id:
                        item.supplier = sup_obj
                        update_fields.append('supplier')
                except Exception:
                    pass

            if update_fields:
                update_fields.append('updated_at')
                item.save(update_fields=update_fields)

            # Optional SupplierOrder linkage on positive restock with batch_key
            batch_key = (request.data.get('batch_key') or '').strip()
            target_sup_id = supplier_id_param or item.supplier_id
            if change > 0 and batch_key and target_sup_id:
                try:
                    sup_obj = Supplier.objects.filter(pk=int(target_sup_id)).first()
                    if sup_obj:
                        target_order = SupplierOrder.objects.filter(
                            batch_key=batch_key,
                            supplier_id=sup_obj.id,
                            status='unpaid'
                        ).first()
                        line_cost = Decimal(str(item.cost_price or '0.00'))
                        line_total = (line_cost * Decimal(str(change))).quantize(Decimal('0.01'))
                        staff_name = staff.name if (staff and hasattr(staff, 'name')) else 'Admin'

                        if not target_order:
                            target_order = SupplierOrder.objects.create(
                                supplier=sup_obj,
                                store=item.store,
                                title=f"Bulk Inventory Order ({timezone.now().strftime('%d %b %Y')})",
                                total_amount=line_total,
                                paid_amount=Decimal('0.00'),
                                status='unpaid',
                                delivery_status='pending',
                                order_date=timezone.now().date(),
                                batch_key=batch_key,
                                recorded_by=staff if (staff and hasattr(staff, 'pk')) else None,
                                recorded_by_name=staff_name,
                            )
                        else:
                            target_order.total_amount = (target_order.total_amount + line_total).quantize(Decimal('0.01'))
                            target_order.save(update_fields=['total_amount', 'status'])

                        SupplierOrderItem.objects.create(
                            order=target_order,
                            item=item,
                            item_name=item.name,
                            item_uid=item.uid or '',
                            quantity=int(change),
                            cost_price=line_cost,
                            line_total=line_total,
                        )
                except Exception as sup_err:
                    import logging
                    logging.getLogger(__name__).warning("Restock supplier order link error: %s", sup_err)

        item.refresh_from_db()

        return Response({
            'message': f"Stock adjusted by {change:+d} successfully.",
            'item': ItemSerializer(item, context={'request': request}).data,
            'movement': StockMovementSerializer(movement).data
        })

    @action(detail=True, methods=['patch'], url_path=r'design-variants/(?P<variant_id>\d+)')
    def update_design_variant(self, request, pk=None, variant_id=None):
        """
        Update a single ItemVariant (name, quantity, image_id) exclusively without
        altering other variants or shared parent product fields.
        """
        from .serializers import ItemVariantSerializer

        item = self.get_object()
        variant = ItemVariant.objects.filter(id=variant_id, item=item).first()
        if not variant:
            return Response({'error': 'Design variant not found for this product.'}, status=status.HTTP_404_NOT_FOUND)

        staff = get_current_staff(request)
        data = request.data or {}

        with transaction.atomic():
            update_fields = []
            old_name = variant.name
            old_qty = variant.quantity

            if 'name' in data:
                new_name = str(data.get('name') or '').strip()
                if not new_name:
                    return Response({'error': 'Variant name cannot be empty.'}, status=status.HTTP_400_BAD_REQUEST)
                if item.design_variants.filter(name__iexact=new_name).exclude(id=variant.id).exists():
                    return Response({'error': f'Variant "{new_name}" already exists on this product.'}, status=status.HTTP_400_BAD_REQUEST)
                if new_name != variant.name:
                    variant.name = new_name
                    update_fields.append('name')

            if 'image_id' in data:
                raw_img_id = data.get('image_id')
                if raw_img_id in (None, ''):
                    if variant.image_id is not None:
                        variant.image = None
                        update_fields.append('image')
                else:
                    try:
                        img_obj = ItemImage.objects.filter(id=int(raw_img_id), item=item).first()
                    except (TypeError, ValueError):
                        img_obj = None
                    if not img_obj:
                        return Response({'error': 'Selected image does not belong to this product.'}, status=status.HTTP_400_BAD_REQUEST)
                    if variant.image_id != img_obj.id:
                        variant.image = img_obj
                        update_fields.append('image')

            if 'quantity' in data and data.get('quantity') not in (None, ''):
                try:
                    new_qty = int(data.get('quantity'))
                except (TypeError, ValueError):
                    return Response({'error': 'Variant quantity must be a whole number.'}, status=status.HTTP_400_BAD_REQUEST)
                if new_qty < 0:
                    return Response({'error': 'Variant quantity cannot be negative.'}, status=status.HTTP_400_BAD_REQUEST)

                if new_qty != old_qty:
                    delta = new_qty - old_qty
                    variant.quantity = new_qty
                    update_fields.append('quantity')
                    adjust_stock(
                        item=item,
                        change=delta,
                        reason=StockMovement.REASON_MANUAL_ADJUSTMENT,
                        note=f"Inline variant edit [{variant.name or old_name}: {old_qty} → {new_qty}]",
                        performed_by=staff,
                    )

            if update_fields:
                update_fields.append('updated_at')
                variant.save(update_fields=update_fields)

        item.refresh_from_db()
        return Response({
            'variant': ItemVariantSerializer(variant, context={'request': request}).data,
            'item': ItemSerializer(item, context={'request': request}).data,
        })

    @action(detail=True, methods=['get'], url_path='barcode')
    def barcode_action(self, request, pk=None):
        """Generates and serves a Code128 barcode image (PNG) for printing/display."""
        item = self.get_object()
        buffer = generate_barcode_image(item.uid)

        download = request.query_params.get('download') == '1'
        response = HttpResponse(buffer.getvalue(), content_type='image/png')
        response['Cache-Control'] = 'no-cache, must-revalidate'
        if download:
            response['Content-Disposition'] = f'attachment; filename="barcode_{item.uid}.png"'
        else:
            response['Content-Disposition'] = f'inline; filename="barcode_{item.uid}.png"'
        return response

    @action(detail=True, methods=['post'], url_path='upload-images', parser_classes=[MultiPartParser, FormParser])
    def upload_images(self, request, pk=None):
        """
        Accepts multiple images in one request, converts each to WebP server-side,
        and saves them. Original files are never permanently persisted.
        """
        item = self.get_object()
        files = request.FILES.getlist('images')

        if not files:
            return Response(
                {'error': 'No image files provided under "images" key.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        has_existing_images = item.images.exists()
        created_images = []

        for idx, uploaded_file in enumerate(files):
            # Convert to WebP in-memory ContentFile
            webp_content_file = convert_image_to_webp(uploaded_file)
            is_primary = (not has_existing_images and idx == 0)

            image_instance = ItemImage.objects.create(
                item=item,
                image=webp_content_file,
                is_primary=is_primary,
                order=item.images.count() + idx
            )
            created_images.append(image_instance)

        # If item has valid weight (> 0) and is not yet listed on website, auto-list it now!
        if not item.is_listed_on_website and item.weight and item.weight > Decimal('0.00'):
            from django.utils import timezone
            item.is_listed_on_website = True
            item.listed_on_website_at = timezone.now()
            item.save(update_fields=['is_listed_on_website', 'listed_on_website_at', 'updated_at'])

        return Response(
            ItemImageSerializer(created_images, many=True, context={'request': request}).data,
            status=status.HTTP_201_CREATED
        )

    @action(detail=True, methods=['get'], url_path='stock-movements')
    def stock_movements(self, request, pk=None):
        """Fetches the audit history ledger of stock movements for this item with optional pagination."""
        item = self.get_object()
        qs = item.stock_movements.all()
        start_time = parse_filter_datetime(request.query_params.get('start_time'))
        end_time = parse_filter_datetime(request.query_params.get('end_time'))
        if start_time:
            qs = qs.filter(created_at__gte=start_time)
        if end_time:
            qs = qs.filter(created_at__lte=end_time)
        qs = qs.order_by('-created_at')

        page = self.paginate_queryset(qs)
        if page is not None:
            serializer = StockMovementSerializer(page, many=True)
            return self.get_paginated_response(serializer.data)

        serializer = StockMovementSerializer(qs, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser, JSONParser], url_path='report-broken')
    def report_broken(self, request, pk=None):
        """Action endpoint to report and write off broken units directly on a specific item."""
        item = self.get_object()
        quantity = request.data.get('quantity')
        reason = request.data.get('reason')
        proof_image = request.FILES.get('proof_image') or request.data.get('proof_image')
        variant_id = request.data.get('variant') or request.data.get('variant_id')
        member = get_current_staff(request)

        try:
            report = report_broken_item(
                item_id=item.id,
                quantity=quantity,
                reason=reason,
                proof_image=proof_image,
                performed_by=member,
                user_display=getattr(member, 'name', '') or str(request.user),
                variant_id=variant_id
            )
        except Exception as e:
            if hasattr(e, 'detail'):
                return Response(e.detail, status=status.HTTP_400_BAD_REQUEST)
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        serializer = BrokenItemReportSerializer(report, context={'request': request})
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['get'], url_path='product-analytics')
    def product_analytics(self, request, pk=None):
        """
        Comprehensive product detail analytics endpoint:
        Provides lifetime cost/selling price histories, sales KPIs,
        best/lowest selling month/week/day, subcategory comparative analysis,
        and continuous multi-granularity time-series from item.created_at to current day.
        """
        item = self.get_object()
        data = get_product_analytics(item, request=request)
        return Response(data)

    @action(detail=True, methods=['get'], url_path='peer-rankings')
    def peer_rankings(self, request, pk=None):
        """
        Server-side paginated peer ranking standings for this item.
        Accepts:
        - scope_type: 'all' | 'category' | 'subcategory' | 'supplier' (default: 'all')
        - scope_id: int ID of category/subcategory/supplier if applicable
        - metric: 'revenue' | 'profit' | 'units_sold' | 'margin_pct' | 'markup_pct' | 'velocity' | 'stock'
        - sort_ascending: 'true' | 'false' (default: false)
        - search: optional string search filter
        - page: int page number
        - page_size: int items per page (default: 15)
        - auto_target: 'true' | 'false' (default: true; if page not provided, serves page containing item)
        """
        item = self.get_object()
        scope_type = request.query_params.get('scope_type') or request.query_params.get('scope') or 'all'
        scope_id = request.query_params.get('scope_id')
        if scope_id and str(scope_id).isdigit():
            scope_id = int(scope_id)
        else:
            scope_id = None

        metric = request.query_params.get('metric', 'revenue')
        sort_ascending = request.query_params.get('sort_ascending') in ('true', '1', 'True')
        search_query = request.query_params.get('search', '').strip()
        page = request.query_params.get('page')
        page_size = request.query_params.get('page_size', 15)
        auto_target = request.query_params.get('auto_target', 'true') in ('true', '1', 'True')

        data = get_product_peer_rankings(
            item=item,
            scope_type=scope_type,
            scope_id=scope_id,
            metric=metric,
            sort_ascending=sort_ascending,
            search_query=search_query,
            page=page,
            page_size=page_size,
            auto_target_item=auto_target,
            request=request,
        )
        return Response(data)

    @action(detail=False, methods=['get'], url_path='check-uid')
    def check_uid(self, request):
        """
        Fast lookup endpoint to check if a UID / Barcode already exists in inventory.
        Query params:
        - uid: string to check (required)
        - exclude_id: optional integer item ID to exclude (for edit scenarios)
        """
        uid = request.query_params.get('uid', '').strip()
        if not uid:
            return Response({'exists': False, 'uid': ''})

        exclude_id = request.query_params.get('exclude_id')
        qs = Item.objects.filter(uid__iexact=uid)
        if exclude_id:
            try:
                qs = qs.exclude(pk=int(exclude_id))
            except (ValueError, TypeError):
                pass

        exists = qs.exists()
        if exists:
            item = qs.select_related('store').first()
            return Response({
                'exists': True,
                'uid': uid,
                'item_id': item.id,
                'item_name': item.name,
                'store_id': item.store.id if item.store else None,
                'store_name': item.store.name if item.store else 'Unknown Store',
            })

        return Response({
            'exists': False,
            'uid': uid,
        })

    @action(detail=False, methods=['get'], url_path='by-uid/(?P<uid>[^/.]+)')
    def by_uid(self, request, uid=None):
        """
        Instant lookup endpoint for barcode scanner input.
        Jumps directly to item matching the scanned UID or legacy UID.
        Gracefully handles scanner symbology prefixes, control characters, leading zeroes, and zero-padding.
        """
        raw_uid = (uid or '').strip()
        import re
        # Strip control characters & common scanner symbology prefixes (e.g. ]C1, ]e0, \r, \n)
        clean_uid = re.sub(r'[\x00-\x1f\x7f-\x9f]', '', raw_uid)
        clean_uid = re.sub(r'^\][A-Za-z0-9]{2}', '', clean_uid).strip().strip("'\" \t\r\n")

        qs = self.get_queryset()
        member = get_current_staff(request)

        # 1. Exact match on uid or legacy_uid
        item = qs.filter(Q(uid__iexact=clean_uid) | Q(legacy_uid__iexact=clean_uid)).first()

        # 2. Padded 7-digit fallback if numeric string
        if not item and clean_uid.isdigit() and len(clean_uid) < 7:
            padded = clean_uid.zfill(7)
            item = qs.filter(Q(uid__iexact=padded) | Q(legacy_uid__iexact=padded)).first()

        # 3. Stripped leading zeroes fallback
        if not item and clean_uid.startswith('0') and len(clean_uid) > 1:
            stripped = clean_uid.lstrip('0')
            item = qs.filter(Q(uid__iexact=stripped) | Q(legacy_uid__iexact=stripped)).first()

        # 4. Alphanumeric match (ignore special characters/spaces)
        if not item:
            clean_alpha = re.sub(r'[^a-zA-Z0-9]', '', clean_uid)
            if clean_alpha and len(clean_alpha) >= 3:
                item = qs.filter(Q(uid__iexact=clean_alpha) | Q(legacy_uid__iexact=clean_alpha)).first()

        # 5. Global fallback across stores if user is owner and item wasn't in currently filtered store
        if not item and member and getattr(member, 'is_owner', False):
            item = Item.objects.filter(Q(uid__iexact=clean_uid) | Q(legacy_uid__iexact=clean_uid)).first()
            if not item and clean_uid.isdigit() and len(clean_uid) < 7:
                item = Item.objects.filter(Q(uid__iexact=clean_uid.zfill(7)) | Q(legacy_uid__iexact=clean_uid.zfill(7))).first()

        if not item:
            raise Http404(f"Item with barcode/UID '{uid}' was not found.")

        serializer = ItemSerializer(item, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['post'], url_path='extract-from-bill')
    def extract_from_bill(self, request):
        """
        AI Multimodal OCR Endpoint: Reads handwritten / printed bills & invoices,
        extracts product details with per-field confidence scores, and supports multi-key rotation.
        """
        files = request.FILES.getlist('files') or request.FILES.getlist('images')
        single_file = request.FILES.get('file') or request.FILES.get('image')
        if single_file and single_file not in files:
            files.append(single_file)

        if not files:
            return Response(
                {'error': 'No bill image or document files provided. Please upload at least one image or PDF file.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Parse optional custom API keys passed by the client
        api_keys = []
        raw_keys = request.data.get('api_keys')
        if raw_keys:
            if isinstance(raw_keys, list):
                api_keys = raw_keys
            elif isinstance(raw_keys, str):
                try:
                    parsed_keys = json.loads(raw_keys)
                    if isinstance(parsed_keys, list):
                        api_keys = parsed_keys
                    else:
                        api_keys = [raw_keys]
                except Exception:
                    api_keys = [k.strip() for k in raw_keys.split(',') if k.strip()]

        # Custom Special Instructions / Override prompt
        custom_request = request.data.get('custom_request', '')
        if not isinstance(custom_request, str):
            custom_request = ''
        else:
            custom_request = custom_request.strip()

        # Prepare files data
        files_data = []
        for f in files:
            files_data.append({
                'name': f.name,
                'bytes': f.read(),
                'mime_type': getattr(f, 'content_type', 'image/jpeg') or 'image/jpeg'
            })

        # Fetch available store subcategories and suppliers
        subcats_qs = SubCategory.objects.all()
        subcategories_list = [{'id': sc.id, 'name': sc.name} for sc in subcats_qs]

        suppliers_qs = Supplier.objects.filter(is_active=True)
        suppliers_list = [{'id': s.id, 'name': s.name} for s in suppliers_qs]

        try:
            result = extract_products_from_bill(
                files_data=files_data,
                custom_api_keys=api_keys,
                available_subcategories=subcategories_list,
                available_suppliers=suppliers_list,
                custom_request=custom_request
            )
            return Response(result, status=status.HTTP_200_OK)
        except RuntimeError as r_err:
            try:
                err_data = json.loads(str(r_err))
                return Response(
                    err_data,
                    status=status.HTTP_429_TOO_MANY_REQUESTS if err_data.get('quota_exhausted') else status.HTTP_500_INTERNAL_SERVER_ERROR
                )
            except Exception:
                return Response({'error': str(r_err)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        except Exception as ex:
            return Response({'error': str(ex)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['post'], url_path='bulk-create')
    def bulk_create_items(self, request):
        """
        High-performance bulk item registration endpoint.
        Creates hundreds or thousands of products in one transactional request,
        preventing rate-limiting (429) errors and eliminating single-item network overhead.
        """
        items_data = request.data.get('items', [])
        if not items_data or not isinstance(items_data, list):
            return Response({'error': 'A non-empty "items" list is required.'}, status=status.HTTP_400_BAD_REQUEST)

        member = get_current_staff(request)
        default_store = None
        if member and member.store:
            default_store = member.store
        else:
            first_store_id = request.data.get('store') or (items_data[0].get('store') if items_data else None)
            if first_store_id:
                default_store = Store.objects.filter(pk=first_store_id).first()
            if not default_store:
                default_store = Store.objects.first()

        if not default_store:
            return Response({'error': 'No active store found to associate items with.'}, status=status.HTTP_400_BAD_REQUEST)

        # Enforce section restriction if user has assigned_section scope
        forced_section = None
        if member and not member.is_owner and member.effective_inventory_scope == 'assigned_section':
            if not member.section:
                return Response({'error': 'Your account is restricted to your assigned section, but none is set.'}, status=status.HTTP_403_FORBIDDEN)
            forced_section = member.section

        # Fetch known existing UIDs in one query to prevent duplicate clashes
        existing_uids_set = set(
            Item.objects.values_list('uid', flat=True)
        )
        existing_uids_lower = {u.lower() for u in existing_uids_set if u}

        # Cache existing lookup entities for maximum query speed
        all_subcategories = {s.id: s for s in SubCategory.objects.all()}
        all_suppliers = {s.id: s for s in Supplier.objects.all()}
        all_sections = {s.id: s for s in Section.objects.all()}

        from .models import GlobalSequence
        from decimal import Decimal

        created_items = []
        created_movements = []
        m2m_subcategories_map = []  # list of (item, subcat_ids)
        errors = []

        with transaction.atomic():
            # Reserve sequential UIDs for all items needing an auto-generated UID
            items_needing_uid = [item for item in items_data if not (item.get('uid') and str(item.get('uid')).strip())]
            
            allocated_uids = []
            if items_needing_uid:
                base_start = 1000000
                seq_obj, _ = GlobalSequence.objects.select_for_update().get_or_create(
                    name="item_uid",
                    defaults={'current_value': base_start - 1}
                )
                if seq_obj.current_value < (base_start - 1):
                    existing_nums = [
                        int(u) for u in existing_uids_set if u and u.isdigit() and base_start <= int(u) < 100000000
                    ]
                    seq_obj.current_value = max(existing_nums) if existing_nums else (base_start - 1)

                curr_num = seq_obj.current_value
                for _ in items_needing_uid:
                    curr_num += 1
                    while str(curr_num).lower() in existing_uids_lower:
                        curr_num += 1
                    allocated_uids.append(str(curr_num))
                    existing_uids_lower.add(str(curr_num).lower())

                seq_obj.current_value = curr_num
                seq_obj.save(update_fields=['current_value', 'updated_at'])

            allocated_uid_idx = 0
            staff_name = member.name if member else 'Owner / Admin'
            staff_role = getattr(member.role, 'name', 'Owner') if (member and member.role) else 'Owner'

            for idx, raw in enumerate(items_data):
                item_name = str(raw.get('name', '')).strip()
                if not item_name:
                    errors.append({'index': idx, 'error': 'Product name is required.'})
                    continue

                custom_uid = str(raw.get('uid', '')).strip() if raw.get('uid') else ''
                if custom_uid:
                    if custom_uid.lower() in existing_uids_lower:
                        errors.append({'index': idx, 'name': item_name, 'error': f"UID/Barcode '{custom_uid}' already exists."})
                        continue
                    final_uid = custom_uid
                    final_source = Item.SOURCE_LEGACY
                    final_legacy_uid = custom_uid
                    existing_uids_lower.add(custom_uid.lower())
                else:
                    final_uid = allocated_uids[allocated_uid_idx]
                    allocated_uid_idx += 1
                    final_source = Item.SOURCE_NEW
                    final_legacy_uid = None

                # Store resolution
                raw_store_id = raw.get('store')
                item_store = default_store
                if not (member and member.store) and raw_store_id:
                    s_found = Store.objects.filter(pk=raw_store_id).first()
                    if s_found:
                        item_store = s_found

                # Section resolution
                item_section = forced_section
                if not item_section:
                    sec_id = raw.get('sectionId') or raw.get('section')
                    if sec_id:
                        item_section = all_sections.get(int(sec_id) if str(sec_id).isdigit() else sec_id)

                # Supplier resolution
                sup_id = raw.get('supplierId') or raw.get('supplier')
                item_supplier = all_suppliers.get(int(sup_id) if str(sup_id).isdigit() else sup_id) if sup_id else None

                # Prices and Stock
                try:
                    c_price = Decimal(str(raw.get('cost_price', 0) or 0))
                except Exception:
                    c_price = Decimal('0.00')

                try:
                    s_price = Decimal(str(raw.get('selling_price', 0) or 0))
                except Exception:
                    s_price = Decimal('0.00')

                raw_mrp = raw.get('mrp_val') if raw.get('mrp_val') is not None else raw.get('mrp')
                try:
                    mrp_dec = Decimal(str(raw_mrp)) if (raw_mrp is not None and str(raw_mrp).strip() != '') else None
                except Exception:
                    mrp_dec = None

                # Quantities
                init_qty = raw.get('initialQuantity')
                if init_qty is None or str(init_qty).strip() == '':
                    init_qty = raw.get('initial_quantity')
                if init_qty is None or str(init_qty).strip() == '':
                    init_qty = raw.get('quantity', 0)
                try:
                    qty_int = int(init_qty)
                except Exception:
                    qty_int = 0

                # Subcategories
                subcat_ids = raw.get('subcategories') or []
                primary_sub = None
                valid_subcat_ids = []
                for sc_id in subcat_ids:
                    num_sc_id = int(sc_id) if str(sc_id).isdigit() else sc_id
                    if num_sc_id in all_subcategories:
                        valid_subcat_ids.append(num_sc_id)
                        if not primary_sub:
                            primary_sub = all_subcategories[num_sc_id]

                item_obj = Item(
                    uid=final_uid,
                    name=item_name,
                    quantity=qty_int,
                    cost_price=c_price,
                    selling_price=s_price,
                    mrp=mrp_dec,
                    store=item_store,
                    supplier=item_supplier,
                    section=item_section,
                    primary_subcategory=primary_sub,
                    location_section=str(raw.get('location_section') or raw.get('locationSection') or '').strip(),
                    expiry_date=raw.get('expiry_date') or raw.get('expiryDate') or None,
                    weight=Decimal(str(raw.get('weight'))) if raw.get('weight') else None,
                    length=Decimal(str(raw.get('length'))) if raw.get('length') else None,
                    width=Decimal(str(raw.get('width'))) if raw.get('width') else None,
                    height=Decimal(str(raw.get('height'))) if raw.get('height') else None,
                    description=str(raw.get('description') or '').strip(),
                    source=final_source,
                    legacy_uid=final_legacy_uid,
                    needs_new_barcode_printed=True,
                )
                created_items.append((item_obj, qty_int, valid_subcat_ids))

            if errors and len(created_items) == 0:
                return Response({'error': 'Failed to validate batch items.', 'errors': errors}, status=status.HTTP_400_BAD_REQUEST)

            # Bulk save all items in a single query
            to_save_models = [it[0] for it in created_items]
            Item.objects.bulk_create(to_save_models)

            # Re-fetch items to get assigned primary keys for StockMovement and M2M subcategories
            saved_uids = [it.uid for it in to_save_models]
            saved_items_by_uid = {it.uid: it for it in Item.objects.filter(uid__in=saved_uids)}

            # Create immutable ledger records for all products
            for item_obj, qty_int, valid_subcat_ids in created_items:
                persisted = saved_items_by_uid.get(item_obj.uid)
                if not persisted:
                    continue
                created_movements.append(StockMovement(
                    item=persisted,
                    change=qty_int,
                    reason=StockMovement.REASON_RESTOCK,
                    note="Initial stock assigned upon bulk product creation." if qty_int > 0 else "Product registered with 0 initial stock.",
                    performed_by=member if (member and hasattr(member, 'pk')) else None,
                    performed_by_name=staff_name,
                    performed_by_role=staff_role
                ))
                if valid_subcat_ids:
                    m2m_subcategories_map.append((persisted, valid_subcat_ids))

            if created_movements:
                StockMovement.objects.bulk_create(created_movements)

            # Bulk populate subcategories ManyToMany relationships
            ItemSubCategoryThrough = Item.subcategories.through
            through_objects = []
            for persisted, sub_ids in m2m_subcategories_map:
                for sid in sub_ids:
                    through_objects.append(ItemSubCategoryThrough(
                        item_id=persisted.id,
                        subcategory_id=sid
                    ))
            if through_objects:
                ItemSubCategoryThrough.objects.bulk_create(through_objects, ignore_conflicts=True)

            # Auto-create supplier orders for bulk created items
            try:
                supplier_items_map = {}
                for item_obj, _qty, _subcats in created_items:
                    persisted = saved_items_by_uid.get(item_obj.uid)
                    if not persisted:
                        continue
                    if persisted.supplier_id:
                        s_id = persisted.supplier_id
                        if s_id not in supplier_items_map:
                            supplier_items_map[s_id] = []
                        supplier_items_map[s_id].append(persisted)

                batch_key = str(request.data.get('batch_key') or '').strip()
                for s_id, items_list in supplier_items_map.items():
                    supplier_obj = Supplier.objects.filter(id=s_id).first()
                    if not supplier_obj:
                        continue
                    
                    target_order = None
                    if batch_key:
                        target_order = SupplierOrder.objects.filter(
                            batch_key=batch_key,
                            supplier_id=s_id,
                            status='unpaid'
                        ).first()

                    order_total = sum(
                        Decimal(str(it.cost_price or '0.00')) * Decimal(str(it.quantity or 1))
                        for it in items_list
                    )

                    if not target_order:
                        first_store = items_list[0].store
                        target_order = SupplierOrder.objects.create(
                            supplier=supplier_obj,
                            store=first_store,
                            title=f"Bulk Inventory Order ({timezone.now().strftime('%d %b %Y')})",
                            total_amount=order_total,
                            paid_amount=Decimal('0.00'),
                            status='unpaid',
                            delivery_status='pending',
                            order_date=timezone.now().date(),
                            batch_key=batch_key,
                            recorded_by=member if (member and hasattr(member, 'pk')) else None,
                            recorded_by_name=staff_name,
                        )
                    else:
                        target_order.total_amount += order_total
                        target_order.save(update_fields=['total_amount', 'status'])

                    order_items_to_create = []
                    for it in items_list:
                        qty = int(it.quantity or 1)
                        cost = Decimal(str(it.cost_price or '0.00'))
                        order_items_to_create.append(SupplierOrderItem(
                            order=target_order,
                            item=it,
                            item_name=it.name,
                            item_uid=it.uid or '',
                            quantity=qty,
                            cost_price=cost,
                            line_total=cost * qty,
                        ))
                    if order_items_to_create:
                        SupplierOrderItem.objects.bulk_create(order_items_to_create)
            except Exception as sup_err:
                import logging
                logging.getLogger(__name__).warning("Bulk create supplier order auto-generation error: %s", sup_err)

        return Response({
            'success': True,
            'created_count': len(created_items),
            'skipped_count': len(errors),
            'errors': errors
        }, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'], url_path='gemini-status')
    def gemini_status(self, request):
        """Returns the status and count of Gemini API keys configured in backend/.env without exposing secret keys."""
        env_keys = get_configured_gemini_api_keys()
        masked_keys = []
        for idx, k in enumerate(env_keys):
            if len(k) > 10:
                masked = f"{k[:6]}••••••••••••••••{k[-4:]}"
            else:
                masked = "••••••••••••"
            masked_keys.append({
                'id': f"env_key_{idx + 1}",
                'label': f"Environment Key #{idx + 1}",
                'masked': masked,
                'priority': idx + 1,
            })
        return Response({
            'has_keys': len(env_keys) > 0,
            'keys_count': len(env_keys),
            'keys': masked_keys,
            'source': '.env (GEMINI_API_KEYS)',
        }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['get', 'post'], url_path='test-gemini-key')
    def test_gemini_key(self, request):
        """Validates a Gemini API key connection, testing a specific key index or the first available key in backend/.env."""
        api_key = request.data.get('api_key', '').strip() if request.method == 'POST' else ''
        key_index = request.data.get('key_index') if request.method == 'POST' else request.query_params.get('key_index')
        env_keys = get_configured_gemini_api_keys()

        if not api_key:
            if env_keys:
                idx = 0
                if key_index is not None:
                    try:
                        idx = int(key_index)
                        if idx < 0 or idx >= len(env_keys):
                            idx = 0
                    except (ValueError, TypeError):
                        idx = 0
                api_key = env_keys[idx]
            else:
                return Response({
                    'success': False,
                    'error': 'No Gemini API keys configured. Please add GEMINI_API_KEYS=key1,key2 in backend/.env',
                    'env_keys_count': 0
                }, status=status.HTTP_400_BAD_REQUEST)

        try:
            res = test_gemini_api_key(api_key)
            res['env_keys_count'] = len(env_keys)
            return Response(res, status=status.HTTP_200_OK)
        except Exception as ex:
            return Response({'error': str(ex), 'env_keys_count': len(env_keys)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['post'], url_path='bulk-ai-generate-descriptions')
    def bulk_ai_generate_descriptions(self, request):
        """
        Starts an asynchronous server-side background job to generate e-commerce
        descriptions for selected or all eligible items using Gemini Vision.
        """
        item_ids = request.data.get('item_ids', [])
        generate_name_ids = request.data.get('generate_name_ids', [])
        store_id = request.data.get('store_id')

        member = get_current_staff(request)
        store = None
        if member and member.store:
            store = member.store
        elif store_id:
            store = Store.objects.filter(pk=store_id).first()
        if not store:
            store = Store.objects.first()

        if not store:
            return Response({'error': 'No active store found for batch processing.'}, status=status.HTTP_400_BAD_REQUEST)

        # Build target item queryset
        if item_ids and isinstance(item_ids, list) and len(item_ids) > 0:
            target_items = Item.objects.filter(id__in=item_ids, store=store)
        else:
            # All items in store
            target_items = Item.objects.filter(store=store)

        target_ids = list(target_items.values_list('id', flat=True))
        if not target_ids:
            return Response({'error': 'No eligible products found for description generation.'}, status=status.HTTP_400_BAD_REQUEST)

        # Resolve which items require AI name generation first
        if isinstance(generate_name_ids, list) and len(generate_name_ids) > 0:
            valid_gen_name_ids = [gid for gid in generate_name_ids if gid in target_ids]
        else:
            # Auto-include items marked with needs_better_name
            valid_gen_name_ids = list(target_items.filter(needs_better_name=True).values_list('id', flat=True))

        # Enqueue items for the local Vision pull worker (never calls Gemini)
        job = enqueue_bulk_catalog_vision_job(
            store=store,
            target_ids=target_ids,
            valid_gen_name_ids=valid_gen_name_ids,
        )

        return Response({
            'success': True,
            'job': AIDescriptionBatchJobSerializer(job).data,
            'message': f"Queued {len(target_ids)} item(s) for local Vision AI generation."
        }, status=status.HTTP_202_ACCEPTED)

    @action(detail=False, methods=['post'], url_path='stop-ai-description-job')
    def stop_ai_description_job(self, request):
        """
        Safely halts and cancels an active running AI description job so the
        local Vision pull worker stops claiming remaining items from this batch.
        """
        member = get_current_staff(request)
        store = member.store if member and member.store else None
        store_id = request.data.get('store') or request.query_params.get('store') or (store.id if store else None)
        target_store = Store.objects.filter(pk=store_id).first() if store_id else (store or Store.objects.first())

        job_id = request.data.get('job_id')
        job = None
        if job_id and job_id not in ['active', 'latest', 'virtual']:
            job = AIDescriptionBatchJob.objects.filter(id=job_id).first()
        if not job and target_store:
            job = AIDescriptionBatchJob.objects.filter(store=target_store, status=AIDescriptionBatchJob.STATUS_RUNNING).first()
            if not job:
                job = AIDescriptionBatchJob.objects.filter(store=target_store).order_by('-created_at').first()

        if not job:
            return Response({'error': 'No active AI generation job found to stop.'}, status=status.HTTP_404_NOT_FOUND)

        job.status = AIDescriptionBatchJob.STATUS_CANCELLED
        job.status_message = 'Generation stopped by user.'
        job.save(update_fields=['status', 'status_message', 'updated_at'])

        # Mark remaining pending/generating items as failed/stopped so the pull worker won't claim them
        if job.item_ids:
            Item.objects.filter(id__in=job.item_ids, ai_description_status__in=['generating', 'pending']).update(
                ai_description_status='failed',
                ai_description_error='Generation halted by user.',
                vision_job_id='',
                vision_lease_expires_at=None,
                vision_claimed_at=None,
            )
            Item.objects.filter(id__in=job.item_ids, ai_name_status__in=['generating', 'pending']).update(
                ai_name_status='failed',
                ai_name_error='Generation halted by user.',
                vision_job_id='',
                vision_lease_expires_at=None,
                vision_claimed_at=None,
            )
            sync_batch_job_progress(job)

        return Response({
            'success': True,
            'message': 'AI Studio generation stopped successfully.',
            'job': AIDescriptionBatchJobSerializer(job).data
        })

    @action(detail=False, methods=['get'], url_path='active-ai-description-job')
    def active_ai_description_job(self, request):
        """
        Polls the status of the current or most recent AI description batch generation job.
        """
        reclaim_stale_vision_leases()
        member = get_current_staff(request)
        store = member.store if member and member.store else None
        store_id = request.query_params.get('store') or (store.id if store else None)
        target_store = Store.objects.filter(pk=store_id).first() if store_id else (store or Store.objects.first())

        if not target_store:
            return Response({'active_job': None})

        # Sync/fetch latest job and ensure all items with AI statuses in this store are tracked
        job = AIDescriptionBatchJob.objects.filter(store=target_store).order_by('-created_at').first()
        store_ai_ids = list(Item.objects.filter(store=target_store).exclude(ai_description_status='none').values_list('id', flat=True))

        if not job:
            if store_ai_ids:
                job = AIDescriptionBatchJob.objects.create(
                    store=target_store,
                    status=AIDescriptionBatchJob.STATUS_COMPLETED,
                    total_items=len(store_ai_ids),
                    completed_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status__in=['ready', 'applied']).count(),
                    failed_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status='failed').count(),
                    skipped_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status='skipped_no_image').count(),
                    item_ids=store_ai_ids
                )
                sync_batch_job_progress(job)
            else:
                return Response({'active_job': None})
        else:
            # Sync missing items into job.item_ids if any
            current_ids = list(job.item_ids or [])
            dirty = False
            for sid in store_ai_ids:
                if sid not in current_ids:
                    current_ids.insert(0, sid)
                    dirty = True
            if dirty:
                job.item_ids = current_ids
                job.total_items = len(current_ids)
                job.save(update_fields=['item_ids', 'total_items', 'updated_at'])
            sync_batch_job_progress(job)

        return Response({
            'active_job': AIDescriptionBatchJobSerializer(job).data
        })

    @action(detail=False, methods=['get'], url_path=r'ai-description-jobs/(?P<job_id>[^/.]+)')
    def ai_description_job_detail(self, request, job_id=None):
        """
        Fetches detailed report and item list for a specific AI description batch job for review modal.
        """
        reclaim_stale_vision_leases()
        member = get_current_staff(request)
        store = member.store if member and member.store else None
        store_id = request.query_params.get('store') or (store.id if store else None)
        target_store = Store.objects.filter(pk=store_id).first() if store_id else (store or Store.objects.first())

        if job_id in ['active', 'latest', 'all', 'virtual'] or not job_id:
            qs = AIDescriptionBatchJob.objects.all()
            if target_store:
                qs = qs.filter(store=target_store)
            job = qs.order_by('-created_at').first()
        else:
            try:
                job = AIDescriptionBatchJob.objects.get(id=job_id)
            except (AIDescriptionBatchJob.DoesNotExist, ValueError):
                job = None

        store_ai_ids = list(Item.objects.filter(store=target_store).exclude(ai_description_status='none').values_list('id', flat=True)) if target_store else []

        if not job:
            if store_ai_ids:
                job = AIDescriptionBatchJob.objects.create(
                    store=target_store,
                    status=AIDescriptionBatchJob.STATUS_COMPLETED,
                    total_items=len(store_ai_ids),
                    completed_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status__in=['ready', 'applied']).count(),
                    failed_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status='failed').count(),
                    skipped_items=Item.objects.filter(id__in=store_ai_ids, ai_description_status='skipped_no_image').count(),
                    item_ids=store_ai_ids
                )
                sync_batch_job_progress(job)
            elif job_id in ['active', 'latest', 'all', 'virtual'] or not job_id:
                # Store has never run AI jobs yet — return empty job structure instead of 404
                return Response({
                    'job': None,
                    'items': [],
                    'total_count': 0,
                    'limit': int(request.query_params.get('limit', 20)),
                    'offset': int(request.query_params.get('offset', 0)),
                    'has_more': False,
                    'counts': {
                        'total': 0,
                        'pending': 0,
                        'in_progress': 0,
                        'ready': 0,
                        'ready_names': 0,
                        'total_names': 0,
                        'skipped': 0,
                        'failed': 0,
                        'applied': 0,
                    }
                })
            else:
                return Response({'error': 'AI Description job not found.'}, status=status.HTTP_404_NOT_FOUND)
        else:
            # Sync any new or edited items into job.item_ids
            current_ids = list(job.item_ids or [])
            dirty = False
            for sid in store_ai_ids:
                if sid not in current_ids:
                    current_ids.insert(0, sid)
                    dirty = True
            if dirty:
                job.item_ids = current_ids
                job.total_items = len(current_ids)
                job.save(update_fields=['item_ids', 'total_items', 'updated_at'])
            sync_batch_job_progress(job)

        item_pks = job.item_ids or []
        total_count = len(item_pks)

        # Calculate high-level counts across all items in this job for the header & tabs
        all_job_items_qs = Item.objects.filter(id__in=item_pks)
        counts = {
            'total': total_count,
            'in_progress': all_job_items_qs.filter(
                Q(ai_description_status__in=['pending', 'generating']) |
                Q(ai_name_status__in=['pending', 'generating'])
            ).count(),
            'ready': all_job_items_qs.filter(ai_description_status='ready').count(),
            'ready_names': all_job_items_qs.filter(
                Q(ai_name_status='ready') | (Q(ai_name_draft__gt='') & ~Q(ai_name_status='applied'))
            ).count(),
            'total_names': all_job_items_qs.filter(
                Q(ai_name_draft__gt='') | ~Q(ai_name_status='none') | Q(needs_better_name=True)
            ).count(),
            'skipped': all_job_items_qs.filter(ai_description_status='skipped_no_image').count(),
            'failed': all_job_items_qs.filter(
                Q(ai_description_status='failed') | Q(ai_name_status='failed')
            ).count(),
            'applied': all_job_items_qs.filter(ai_description_status='applied').count(),
            'pending': all_job_items_qs.exclude(ai_description_status='applied').count(),
        }

        # Backend pagination: support limit & offset (defaults: limit=20, offset=0)
        try:
            limit = int(request.query_params.get('limit', 20))
        except (ValueError, TypeError):
            limit = 20
        try:
            offset = int(request.query_params.get('offset', 0))
        except (ValueError, TypeError):
            offset = 0

        # Optional slice of item_pks
        paginated_pks = item_pks[offset:offset + limit] if limit > 0 else item_pks
        has_more = (offset + len(paginated_pks)) < total_count

        items = Item.objects.filter(id__in=paginated_pks).select_related('store').prefetch_related('subcategories', 'subcategories__category', 'images')
        item_map = {item.id: item for item in items}
        ordered_items = [item_map[pk] for pk in paginated_pks if pk in item_map]

        return Response({
            'job': AIDescriptionBatchJobSerializer(job).data,
            'items': AIStudioItemSerializer(ordered_items, many=True, context={'request': request}).data,
            'total_count': total_count,
            'limit': limit,
            'offset': offset,
            'has_more': has_more,
            'counts': counts,
        })

    @action(detail=True, methods=['post'], url_path='ai-generate-description')
    def single_ai_generate_description(self, request, pk=None):
        """
        Queues a single item as 'pending' for the local Qwen2.5-VL pull worker
        without blocking Gunicorn or calling Gemini.
        """
        item = self.get_object()
        primary_img = item.primary_image

        def _sync_item_to_job(item_obj, mark_running=False):
            target_store = item_obj.store or Store.objects.first()
            if not target_store:
                return None
            job_obj = AIDescriptionBatchJob.objects.filter(store=target_store).order_by('-created_at').first()
            if not job_obj:
                job_obj = AIDescriptionBatchJob.objects.create(
                    store=target_store,
                    status=AIDescriptionBatchJob.STATUS_RUNNING if mark_running else AIDescriptionBatchJob.STATUS_COMPLETED,
                    total_items=0,
                    completed_items=0,
                    failed_items=0,
                    skipped_items=0,
                    item_ids=[]
                )
            c_ids = list(job_obj.item_ids or [])
            if item_obj.id not in c_ids:
                c_ids.insert(0, item_obj.id)
            store_ids = list(Item.objects.filter(store=target_store).exclude(ai_description_status='none').values_list('id', flat=True))
            for sid in store_ids:
                if sid not in c_ids:
                    c_ids.append(sid)
            job_obj.item_ids = c_ids
            job_obj.total_items = len(c_ids)
            if mark_running:
                job_obj.status = AIDescriptionBatchJob.STATUS_RUNNING
            job_obj.save(update_fields=['item_ids', 'total_items', 'status', 'updated_at'])
            return sync_batch_job_progress(job_obj)

        if not primary_img or not primary_img.image:
            item.ai_description_status = 'skipped_no_image'
            item.ai_description_error = 'No product image uploaded. Please upload a photo first.'
            item.save(update_fields=['ai_description_status', 'ai_description_error'])
            job_synced = _sync_item_to_job(item)
            return Response({
                'error': 'This item has no product image. Please upload a product image first to generate an AI description.',
                'status': 'skipped_no_image',
                'job': AIDescriptionBatchJobSerializer(job_synced).data if job_synced else None,
                'item': ItemSerializer(item, context={'request': request}).data
            }, status=status.HTTP_400_BAD_REQUEST)

        should_generate_name = bool(request.data.get('generate_name', False)) or item.needs_better_name
        job_type = 'name_and_description' if should_generate_name else 'description_only'
        enqueue_single_catalog_vision_item(item, job_type=job_type)
        job_synced = _sync_item_to_job(item, mark_running=True)

        return Response({
            'success': True,
            'queued': True,
            'status': 'pending',
            'description': '',
            'message': (
                job_synced.status_message
                if job_synced and job_synced.status_message
                else 'Queued for local Vision AI generation.'
            ),
            'item': ItemSerializer(item, context={'request': request}).data,
            'job': AIDescriptionBatchJobSerializer(job_synced).data if job_synced else None
        }, status=status.HTTP_202_ACCEPTED)

    @action(detail=True, methods=['post'], url_path='apply-ai-description')
    def apply_ai_description(self, request, pk=None):
        """
        Commits the generated or edited AI draft description to the live item.description field,
        overwriting any existing description (enforcing 1500 char maximum).
        """
        item = self.get_object()
        custom_text = request.data.get('description')
        desc_to_apply = custom_text if (custom_text is not None and str(custom_text).strip()) else item.ai_description_draft

        if not desc_to_apply or not str(desc_to_apply).strip():
            return Response({'error': 'No description content provided to apply.'}, status=status.HTTP_400_BAD_REQUEST)

        # Overwrite item.description (enforcing max 1500 chars)
        clean_text = str(desc_to_apply).strip()[:1500]
        item.description = clean_text
        item.ai_description_draft = clean_text
        item.ai_description_status = 'applied'
        item.ai_description_error = ''
        item.save(update_fields=['description', 'ai_description_draft', 'ai_description_status', 'ai_description_error', 'updated_at'])

        return Response({
            'success': True,
            'message': 'Description applied and overwritten successfully.',
            'item': ItemSerializer(item, context={'request': request}).data
        })

    @action(detail=True, methods=['post'], url_path='discard-ai-description')
    def discard_ai_description(self, request, pk=None):
        """
        Discards the AI generated draft description for an item, clearing draft and resetting status to 'none'.
        Also updates the batch job tracking so the item is removed from review.
        """
        item = self.get_object()
        item.ai_description_status = 'none'
        item.ai_description_draft = ''
        item.ai_description_error = ''
        item.save(update_fields=['ai_description_status', 'ai_description_draft', 'ai_description_error', 'updated_at'])

        # Update batch job
        target_store = item.store or Store.objects.first()
        job = None
        if target_store:
            job = AIDescriptionBatchJob.objects.filter(store=target_store).order_by('-created_at').first()
            if job and job.item_ids:
                current_ids = [i for i in job.item_ids if i != item.id]
                job.item_ids = current_ids
                job.total_items = len(current_ids)
                all_i = Item.objects.filter(id__in=current_ids)
                job.completed_items = all_i.filter(ai_description_status__in=['ready', 'applied']).count()
                job.failed_items = all_i.filter(ai_description_status='failed').count()
                job.skipped_items = all_i.filter(ai_description_status='skipped_no_image').count()
                job.save()

        return Response({
            'success': True,
            'message': 'AI description draft discarded successfully.',
            'item': ItemSerializer(item, context={'request': request}).data,
            'job': AIDescriptionBatchJobSerializer(job).data if job else None
        })

    @action(detail=False, methods=['post'], url_path='bulk-apply-ai-descriptions')
    def bulk_apply_ai_descriptions(self, request):
        """
        Bulk commits all approved/ready AI draft descriptions to their live item.description fields,
        overwriting existing descriptions (enforcing 1500 char maximum).
        """
        item_ids = request.data.get('item_ids', [])
        member = get_current_staff(request)
        store = member.store if member and member.store else None

        if item_ids and isinstance(item_ids, list) and len(item_ids) > 0:
            qs = Item.objects.filter(id__in=item_ids).exclude(ai_description_draft='')
        else:
            qs = Item.objects.filter(ai_description_status='ready').exclude(ai_description_draft='')

        if store:
            qs = qs.filter(store=store)

        applied_count = 0
        for item in qs:
            if item.ai_description_draft and str(item.ai_description_draft).strip():
                clean_text = str(item.ai_description_draft).strip()[:1500]
                item.description = clean_text
                item.ai_description_draft = clean_text
                item.ai_description_status = 'applied'
                item.ai_description_error = ''
                item.save(update_fields=['description', 'ai_description_draft', 'ai_description_status', 'ai_description_error', 'updated_at'])
                applied_count += 1

        return Response({
            'success': True,
            'applied_count': applied_count,
            'message': f"Successfully applied and overwritten descriptions for {applied_count} items."
        })

    @action(detail=True, methods=['post'], url_path='retry-ai-description')
    def retry_ai_description(self, request, pk=None):
        """
        Retries AI description generation for a failed or skipped item.
        """
        return self.single_ai_generate_description(request, pk=pk)

    @action(detail=True, methods=['post'], url_path='ai-generate-name')
    def single_ai_generate_name(self, request, pk=None):
        """
        Queues a single item for AI product name generation via the local
        Qwen2.5-VL pull worker without blocking Gunicorn or calling Gemini.
        """
        item = self.get_object()
        primary_img = item.primary_image

        if not primary_img or not primary_img.image:
            item.ai_name_status = 'skipped_no_image'
            item.ai_name_error = 'No product image uploaded. Please upload a photo first.'
            item.save(update_fields=['ai_name_status', 'ai_name_error'])
            return Response({
                'error': 'This item has no product image. Please upload a product image first to generate an AI name.',
                'status': 'skipped_no_image',
                'item': ItemSerializer(item, context={'request': request}).data
            }, status=status.HTTP_400_BAD_REQUEST)

        enqueue_single_catalog_vision_item(item, job_type='name_only')
        return Response({
            'success': True,
            'queued': True,
            'status': 'pending',
            'name': '',
            'message': 'Queued for local Vision AI name generation.',
            'item': ItemSerializer(item, context={'request': request}).data,
        }, status=status.HTTP_202_ACCEPTED)

    @action(detail=True, methods=['post'], url_path='apply-ai-name')
    def apply_ai_name(self, request, pk=None):
        """
        Commits the generated or edited AI draft name to the live item.name field.
        """
        item = self.get_object()
        custom_text = request.data.get('name')
        name_to_apply = custom_text if (custom_text is not None and str(custom_text).strip()) else item.ai_name_draft

        if not name_to_apply or not str(name_to_apply).strip():
            return Response({'error': 'No product name provided to apply.'}, status=status.HTTP_400_BAD_REQUEST)

        clean_name = str(name_to_apply).strip()[:150]
        item.name = clean_name
        item.ai_name_draft = clean_name
        item.ai_name_status = 'applied'
        item.ai_name_error = ''
        item.needs_better_name = False
        item.save(update_fields=['name', 'ai_name_draft', 'ai_name_status', 'ai_name_error', 'needs_better_name', 'updated_at'])

        return Response({
            'success': True,
            'message': 'Product name updated successfully.',
            'item': ItemSerializer(item, context={'request': request}).data
        })

    @action(detail=True, methods=['post'], url_path='discard-ai-name')
    def discard_ai_name(self, request, pk=None):
        """
        Discards the AI generated draft name for an item.
        """
        item = self.get_object()
        item.ai_name_status = 'none'
        item.ai_name_draft = ''
        item.ai_name_error = ''
        item.save(update_fields=['ai_name_status', 'ai_name_draft', 'ai_name_error', 'updated_at'])
        return Response({
            'success': True,
            'message': 'AI name draft discarded.',
            'item': ItemSerializer(item, context={'request': request}).data
        })

    @action(detail=False, methods=['post'], url_path='bulk-apply-ai-names')
    def bulk_apply_ai_names(self, request):
        """
        Bulk commits all approved/ready AI draft names to their live item.name fields.
        """
        item_ids = request.data.get('item_ids', [])
        member = get_current_staff(request)
        store = member.store if member and member.store else None

        if item_ids and isinstance(item_ids, list) and len(item_ids) > 0:
            qs = Item.objects.filter(id__in=item_ids).exclude(ai_name_draft='')
        else:
            qs = Item.objects.filter(ai_name_status='ready').exclude(ai_name_draft='')
            if store:
                qs = qs.filter(store=store)

        applied_count = 0
        for item in qs:
            if item.ai_name_draft and str(item.ai_name_draft).strip():
                clean_name = str(item.ai_name_draft).strip()[:150]
                item.name = clean_name
                item.ai_name_draft = clean_name
                item.ai_name_status = 'applied'
                item.ai_name_error = ''
                item.needs_better_name = False
                item.save(update_fields=['name', 'ai_name_draft', 'ai_name_status', 'ai_name_error', 'needs_better_name', 'updated_at'])
                applied_count += 1

        return Response({
            'success': True,
            'applied_count': applied_count,
            'message': f"Successfully applied AI product names to {applied_count} products."
        })

    @action(detail=False, methods=['post'], url_path='bulk-ai-generate-names-only')
    def bulk_ai_generate_names_only(self, request):
        """
        Queues selected items for AI product NAME generation only (no description).
        Returns 202 Accepted immediately; the local Vision pull worker handles inference.
        """
        item_ids = request.data.get('item_ids', [])
        store_id = request.data.get('store_id')
        member = get_current_staff(request)
        store = member.store if member and member.store else None
        if not store and store_id:
            store = Store.objects.filter(pk=store_id).first()
        if not store:
            store = Store.objects.first()
        if not store:
            return Response({'error': 'No active store found.'}, status=status.HTTP_400_BAD_REQUEST)

        if item_ids and isinstance(item_ids, list) and len(item_ids) > 0:
            target_items = Item.objects.filter(id__in=item_ids, store=store)
        else:
            target_items = Item.objects.filter(store=store)

        target_ids = list(target_items.values_list('id', flat=True))
        if not target_ids:
            return Response({'error': 'No eligible products found.'}, status=status.HTTP_400_BAD_REQUEST)

        # Enqueue as name_only for all targets
        job = enqueue_bulk_catalog_vision_job(
            store=store,
            target_ids=target_ids,
            valid_gen_name_ids=target_ids,  # all targets get name generation
        )
        # Override job types to name_only (enqueue_bulk sets name_and_description when in gen_name_set)
        from inventory.models import Item as _Item
        _Item.objects.filter(id__in=target_ids, ai_name_status='pending').update(
            vision_job_type='name_only',
            ai_description_status='none',
        )

        return Response({
            'success': True,
            'job': AIDescriptionBatchJobSerializer(job).data,
            'message': f"Queued {len(target_ids)} item(s) for AI product name generation.",
        }, status=status.HTTP_202_ACCEPTED)

    @action(detail=False, methods=['post'], url_path='bulk-ai-generate-descriptions-only')
    def bulk_ai_generate_descriptions_only(self, request):
        """
        Queues selected items for AI DESCRIPTION generation only (keeps existing names).
        Returns 202 Accepted immediately; the local Vision pull worker handles inference.
        """
        item_ids = request.data.get('item_ids', [])
        store_id = request.data.get('store_id')
        member = get_current_staff(request)
        store = member.store if member and member.store else None
        if not store and store_id:
            store = Store.objects.filter(pk=store_id).first()
        if not store:
            store = Store.objects.first()
        if not store:
            return Response({'error': 'No active store found.'}, status=status.HTTP_400_BAD_REQUEST)

        if item_ids and isinstance(item_ids, list) and len(item_ids) > 0:
            target_items = Item.objects.filter(id__in=item_ids, store=store)
        else:
            target_items = Item.objects.filter(store=store)

        target_ids = list(target_items.values_list('id', flat=True))
        if not target_ids:
            return Response({'error': 'No eligible products found.'}, status=status.HTTP_400_BAD_REQUEST)

        # Enqueue as description_only for all targets (pass empty gen_name_ids)
        job = enqueue_bulk_catalog_vision_job(
            store=store,
            target_ids=target_ids,
            valid_gen_name_ids=[],  # no name generation
        )

        return Response({
            'success': True,
            'job': AIDescriptionBatchJobSerializer(job).data,
            'message': f"Queued {len(target_ids)} item(s) for AI description generation (names kept).",
        }, status=status.HTTP_202_ACCEPTED)

    # ─── Variant & Batch Management Actions ──────────────────────────────────

    @action(detail=True, methods=['get'], url_path='variants')
    def list_variants(self, request, pk=None):
        """
        Returns all Items in the same variant/batch family as this item,
        including the item itself. If the item has no siblings, returns [item].
        """
        item = self.get_object()
        variants = get_item_variants(item)
        return Response({
            'variant_group_id': item.variant_group_id,
            'total_variants': len(variants),
            'variants': ItemSerializer(variants, many=True, context={'request': request}).data,
        })

    @action(detail=False, methods=['get'], url_path='next-uid')
    def get_next_uid(self, request):
        """
        Returns the next sequential unique UID for items/variants.
        """
        return Response({'next_uid': generate_next_uid()})

    @action(detail=True, methods=['post'], url_path='create-variant')
    def create_variant(self, request, pk=None):
        """
        Branches a new product variant/batch from this item.
        Requires at least one differing attribute vs the source item.
        Auto-generates a new uid/barcode unless one is explicitly provided.
        """
        source_item = self.get_object()
        staff = get_current_staff(request)
        variant_data = dict(request.data)

        # Handle uploaded image if present
        if request.FILES.get('image'):
            variant_data['_has_new_image'] = True

        try:
            new_item = create_product_variant(
                source_item=source_item,
                variant_data=variant_data,
                actor=staff,
            )
            # If user uploaded a new image for this variant, apply it as primary
            if request.FILES.get('image'):
                from .models import ItemImage
                webp_file = convert_image_to_webp(request.FILES['image'])
                ItemImage.objects.create(
                    item=new_item,
                    image=webp_file,
                    is_primary=True,
                    order=0,
                )
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            return Response({'error': f'Failed to create variant: {e}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        source_item.refresh_from_db()
        return Response(
            {
                'message': f"Variant '{new_item.uid}' created successfully.",
                'variant': ItemSerializer(new_item, context={'request': request}).data,
                'source_item': ItemSerializer(source_item, context={'request': request}).data,
            },
            status=status.HTTP_201_CREATED
        )

    # ─── Expired Stock Write-Off Actions ─────────────────────────────────────

    @action(detail=False, methods=['get'], url_path='expired-preview')
    def expired_preview(self, request):
        """
        Read-only preview: returns all items past their expiry date with stock > 0,
        along with total units and total potential financial loss (at cost price).
        Does NOT write off anything — safe confirmation step.
        """
        store_id = request.query_params.get('store')
        if not store_id:
            member = get_current_staff(request)
            if member and member.store:
                store_id = member.store.id
        result = preview_expired_stock(store_id=store_id)
        return Response(result)

    @action(detail=False, methods=['post'], url_path='write-off-expired')
    def write_off_expired(self, request):
        """
        Executes the expired stock write-off for all items past their expiry date
        with stock > 0. Creates StockMovement entries with reason='expired' and
        sets each item's quantity to 0.

        Accepts:
        - store (query param or body): restrict to specific store
        - item_id (body): restrict to a single item
        """
        store_id = request.data.get('store') or request.query_params.get('store')
        item_id = request.data.get('item_id')

        if not store_id:
            member = get_current_staff(request)
            if member and member.store:
                store_id = member.store.id

        staff = get_current_staff(request)
        try:
            result = write_off_expired_stock(
                store_id=store_id,
                item_id=item_id,
                actor=staff,
            )
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response({
            'success': True,
            'message': (
                f"Write-off complete. {result['items_written_off_count']} item(s), "
                f"{result['total_units_written_off']} unit(s) written off. "
                f"Total financial loss recorded: ₹{result['total_financial_loss']:,.2f}"
            ),
            **result,
        })


class ItemImageViewSet(viewsets.ModelViewSet):
    queryset = ItemImage.objects.all()
    serializer_class = ItemImageSerializer

    @action(detail=True, methods=['post'], url_path='set-primary')
    def set_primary(self, request, pk=None):
        image = self.get_object()
        image.is_primary = True
        image.save()
        return Response({'message': f"Image {image.id} is now primary."})


class StockMovementViewSet(viewsets.ReadOnlyModelViewSet):
    """
    Store-wide read-only viewset for auditing immutable Stock Movements.
    Enforces store location data isolation for staff members and exposes performed_by staff info.
    """
    queryset = StockMovement.objects.select_related('item', 'item__store', 'performed_by', 'performed_by__role').all()
    serializer_class = StockMovementSerializer
    pagination_class = OptionalPageNumberPagination

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        member = get_current_staff(request)
        if member and not member.role.is_owner:
            allowed = member.role.allowed_modules or []
            if 'inventory' not in allowed:
                raise PermissionDenied("Your role does not have permission to access the Inventory module.")

    def get_queryset(self):
        qs = super().get_queryset()
        member = get_current_staff(self.request)
        item_scope_qs = Item.objects.all()

        # Enforce store location data isolation:
        if member and not member.is_owner and member.store is not None:
            qs = qs.filter(item__store=member.store)
            item_scope_qs = item_scope_qs.filter(store=member.store)
        else:
            store_id = self.request.query_params.get('store')
            if store_id:
                qs = qs.filter(item__store_id=store_id)
                item_scope_qs = item_scope_qs.filter(store_id=store_id)

        item_id = self.request.query_params.get('item')
        if item_id:
            qs = qs.filter(item_id=item_id)

        reason = self.request.query_params.get('reason')
        if reason:
            qs = qs.filter(reason=reason)

        staff_param = self.request.query_params.get('staff')
        if staff_param:
            staff_param = staff_param.strip()
            if staff_param.isdigit():
                qs = qs.filter(
                    Q(performed_by_id=int(staff_param)) |
                    Q(performed_by__staff_id__iexact=staff_param) |
                    Q(performed_by__name__icontains=staff_param) |
                    Q(performed_by_name__icontains=staff_param)
                )
            elif staff_param.lower() in ['owner', 'admin', 'owner / admin', 'system']:
                qs = qs.filter(
                    Q(performed_by__isnull=True) |
                    Q(performed_by__role__is_owner=True) |
                    Q(performed_by_name__icontains='owner') |
                    Q(performed_by_name__icontains='admin') |
                    Q(performed_by_name='')
                )
            else:
                qs = qs.filter(
                    Q(performed_by__staff_id__iexact=staff_param) |
                    Q(performed_by__name__icontains=staff_param) |
                    Q(performed_by_name__icontains=staff_param) |
                    Q(performed_by_role__icontains=staff_param)
                )


        search = self.request.query_params.get('search', '').strip()
        if search:
            search_by = self.request.query_params.get('search_by', 'name_uid').strip().lower()
            if search_by == 'phone':
                digits = re.sub(r'\D', '', search)
                phone_terms = [search]
                if digits and digits != search:
                    phone_terms.append(digits)

                exact_order_q = Q()
                for term in phone_terms:
                    exact_order_q |= Q(customer_phone__iexact=term) | Q(customer__phone__iexact=term)

                exact_invoices = list(
                    SaleOrder.objects.filter(exact_order_q)
                    .values_list('invoice_number', flat=True)
                    .distinct()[:200]
                )
                exact_phone_q = Q(note__icontains=f"({search})")
                if digits and digits != search:
                    exact_phone_q |= Q(note__icontains=f"({digits})")
                for inv_num in exact_invoices:
                    if inv_num:
                        exact_phone_q |= (
                            Q(note__icontains=f"#{inv_num} ") |
                            Q(note__icontains=f"#{inv_num}(") |
                            Q(note__iendswith=f"#{inv_num}")
                        )

                if qs.filter(exact_phone_q).exists():
                    qs = qs.filter(exact_phone_q)
                else:
                    order_q = Q()
                    for term in phone_terms:
                        order_q |= Q(customer_phone__icontains=term) | Q(customer__phone__icontains=term)

                    matched_invoices = list(
                        SaleOrder.objects.filter(order_q)
                        .values_list('invoice_number', flat=True)
                        .distinct()[:200]
                    )
                    phone_q = Q(note__iregex=rf'\([^)]*{re.escape(search)}[^)]*\)')
                    if digits and digits != search:
                        phone_q |= Q(note__iregex=rf'\([^)]*{re.escape(digits)}[^)]*\)')
                    for inv_num in matched_invoices:
                        if inv_num:
                            phone_q |= Q(note__icontains=f"#{inv_num}")
                    qs = qs.filter(phone_q)
            elif search_by == 'invoice':
                clean_inv = search.lstrip('#').strip()
                if clean_inv:
                    exact_inv_q = (
                        Q(note__icontains=f"#{clean_inv} ") |
                        Q(note__icontains=f"#{clean_inv}(") |
                        Q(note__iendswith=f"#{clean_inv}")
                    )
                    exact_orders = list(
                        SaleOrder.objects.filter(
                            Q(invoice_number__iexact=clean_inv) |
                            Q(return_reference__iexact=clean_inv)
                        )
                        .values_list('invoice_number', 'return_reference')
                        .distinct()[:200]
                    )
                    for inv_num, ret_ref in exact_orders:
                        for token in (inv_num, ret_ref):
                            if token:
                                exact_inv_q |= (
                                    Q(note__icontains=f"#{token} ") |
                                    Q(note__icontains=f"#{token}(") |
                                    Q(note__iendswith=f"#{token}")
                                )

                    if qs.filter(exact_inv_q).exists():
                        qs = qs.filter(exact_inv_q)
                    else:
                        inv_q = Q(note__iregex=rf'#[^\s(]*{re.escape(clean_inv)}')
                        matched_orders = list(
                            SaleOrder.objects.filter(
                                Q(invoice_number__icontains=clean_inv) |
                                Q(return_reference__icontains=clean_inv)
                            )
                            .values_list('invoice_number', 'return_reference')
                            .distinct()[:200]
                        )
                        for inv_num, ret_ref in matched_orders:
                            if inv_num:
                                inv_q |= Q(note__icontains=inv_num)
                            if ret_ref:
                                inv_q |= Q(note__icontains=ret_ref)
                        qs = qs.filter(inv_q)
            elif search_by == 'staff':
                qs = qs.filter(
                    Q(performed_by_name__icontains=search) |
                    Q(performed_by_role__icontains=search) |
                    Q(performed_by__name__icontains=search) |
                    Q(performed_by__staff_id__icontains=search)
                )
            elif search_by == 'note':
                qs = qs.filter(Q(note__icontains=search))
            elif search_by == 'all':
                qs = qs.filter(
                    Q(item__name__icontains=search) |
                    Q(item__uid__icontains=search) |
                    Q(note__icontains=search) |
                    Q(performed_by_name__icontains=search) |
                    Q(performed_by_role__icontains=search) |
                    Q(performed_by__name__icontains=search) |
                    Q(performed_by__staff_id__icontains=search)
                )
            else:
                # Default: 'name_uid' — exact UID or exact Name takes strict priority when found
                if item_scope_qs.filter(uid__iexact=search).exists():
                    qs = qs.filter(item__uid__iexact=search)
                elif item_scope_qs.filter(name__iexact=search).exists():
                    qs = qs.filter(item__name__iexact=search)
                else:
                    qs = qs.filter(
                        Q(item__name__icontains=search) |
                        Q(item__uid__icontains=search)
                    )

        start_time = parse_filter_datetime(self.request.query_params.get('start_time'))
        end_time = parse_filter_datetime(self.request.query_params.get('end_time'))
        if start_time:
            qs = qs.filter(created_at__gte=start_time)
        if end_time:
            qs = qs.filter(created_at__lte=end_time)

        ordering = self.request.query_params.get('ordering')
        if ordering in ('created_at', '-created_at', 'change', '-change'):
            return qs.order_by(ordering)
        return qs.order_by('-created_at')

    @action(detail=False, methods=['get'], url_path='audit-summary')
    def audit_summary(self, request):
        """
        Database-level aggregation of audit movements for rapid KPI summary cards.
        """
        qs = self.get_queryset()
        from django.db.models import Sum, Count, Case, When, F
        stats = qs.aggregate(
            total_entries=Count('id'),
            total_inward=Sum(
                Case(
                    When(Q(change__gt=0) & ~Q(reason=StockMovement.REASON_RETURN), then=F('change')),
                    default=0,
                )
            ),
            total_outward=Sum(Case(When(change__lt=0, then=-F('change')), default=0)),
            total_damaged=Sum(Case(When(reason='damage', change__lt=0, then=-F('change')), default=0)),
        )
        current_stock = (
            Item.objects.filter(id__in=qs.values('item_id').distinct())
            .aggregate(total=Sum('quantity'))['total']
            or 0
        )
        return Response({
            'total_entries': stats['total_entries'] or 0,
            'total_inward': stats['total_inward'] or 0,
            'total_outward': stats['total_outward'] or 0,
            'total_damaged': stats['total_damaged'] or 0,
            'current_stock': current_stock,
        }, status=status.HTTP_200_OK)


class BrokenItemReportViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing and auditing broken/damaged inventory reports.
    Provides bulletproof stock deduction, photo proof compliance, and section access filtering.
    """
    queryset = BrokenItemReport.objects.select_related('item', 'store', 'section', 'reported_by', 'stock_movement').all()
    serializer_class = BrokenItemReportSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    pagination_class = OptionalPageNumberPagination

    def get_queryset(self):
        qs = super().get_queryset()
        member = get_current_staff(self.request)
        if member and not getattr(getattr(member, 'role', None), 'is_owner', False):
            scope = getattr(member, 'inventory_scope', None) or getattr(member.role, 'inventory_scope', 'full')
            if scope == 'assigned_section' and getattr(member, 'section_id', None):
                qs = qs.filter(section_id=member.section_id)
            if getattr(member, 'store_id', None):
                qs = qs.filter(store_id=member.store_id)

        store_id = self.request.query_params.get('store')
        if store_id:
            qs = qs.filter(store_id=store_id)
        section_id = self.request.query_params.get('section')
        if section_id:
            qs = qs.filter(section_id=section_id)
        year = self.request.query_params.get('year')
        month = self.request.query_params.get('month')
        if year:
            qs = qs.filter(created_at__year=year)
        if month:
            qs = qs.filter(created_at__month=month)
        search = self.request.query_params.get('search')
        if search:
            qs = qs.filter(
                Q(item__name__icontains=search) |
                Q(item__uid__icontains=search) |
                Q(reason__icontains=search) |
                Q(reported_by_name__icontains=search)
            )
        return qs.order_by('-created_at')

    def create(self, request, *args, **kwargs):
        item_id = request.data.get('item') or request.data.get('item_id')
        if not item_id:
            return Response({'error': 'Item ID is required.'}, status=status.HTTP_400_BAD_REQUEST)

        quantity = request.data.get('quantity')
        reason = request.data.get('reason')
        proof_image = request.FILES.get('proof_image') or request.data.get('proof_image')
        variant_id = request.data.get('variant') or request.data.get('variant_id')

        member = get_current_staff(request)

        try:
            report = report_broken_item(
                item_id=item_id,
                quantity=quantity,
                reason=reason,
                proof_image=proof_image,
                performed_by=member,
                user_display=getattr(member, 'name', '') or str(request.user),
                variant_id=variant_id
            )
        except Exception as e:
            if hasattr(e, 'detail'):
                return Response(e.detail, status=status.HTTP_400_BAD_REQUEST)
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        serializer = self.get_serializer(report, context={'request': request})
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='fine-employee')
    def fine_employee(self, request, pk=None):
        """
        Fines an employee for damaged/broken stock and posts a negative FINE entry to their Employee Ledger.
        Calculations default to 100% of cost price (report.total_loss = quantity * cost_price).
        Validates employee exists, prevents duplicate fining, handles concurrency, and returns updated balance.
        """
        report = self.get_object()

        if report.is_fined:
            emp_name = report.fined_employee.name if report.fined_employee else "an employee"
            return Response(
                {
                    'error': f'This broken item report has already been fined to {emp_name} for ₹{report.fine_amount}.'
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        employee_id = request.data.get('employee_id')
        if not employee_id:
            return Response({'error': 'Employee ID is required.'}, status=status.HTTP_400_BAD_REQUEST)

        from staff.models import Employee, EmployeeLedgerEntry
        from staff.services.ledger import add_entry, get_employee_balance

        try:
            employee = Employee.objects.get(pk=employee_id)
        except Employee.DoesNotExist:
            return Response({'error': f'Employee with ID {employee_id} not found.'}, status=status.HTTP_404_NOT_FOUND)

        # Default to report total_loss if not specified
        raw_fine_amount = request.data.get('fine_amount')
        if raw_fine_amount is not None and str(raw_fine_amount).strip() != '':
            try:
                fine_amount = Decimal(str(raw_fine_amount))
            except Exception:
                return Response({'error': 'Invalid fine amount provided.'}, status=status.HTTP_400_BAD_REQUEST)
        else:
            fine_amount = report.total_loss

        if fine_amount <= Decimal('0.00'):
            return Response({'error': 'Fine amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)

        notes = request.data.get('notes', '').strip()
        custom_note = f"Fine for damaged/broken stock: {report.item.name} ({report.quantity} units @ ₹{report.cost_price})."
        if notes:
            custom_note += f" Reason/Notes: {notes}"

        member = get_current_staff(request)

        with transaction.atomic():
            locked_report = BrokenItemReport.objects.select_for_update().get(pk=report.pk)
            if locked_report.is_fined:
                return Response({'error': 'This report was already fined by another session.'}, status=status.HTTP_400_BAD_REQUEST)

            # Deduct from employee ledger with negative amount
            ledger_entry = add_entry(
                employee=employee,
                store=locked_report.store,
                entry_type=EmployeeLedgerEntry.ENTRY_FINE,
                amount=-abs(fine_amount),
                reference_no=f"BROKEN-FINE-{locked_report.id}",
                note=custom_note,
                actor=member,
            )

            locked_report.is_fined = True
            locked_report.fined_employee = employee
            locked_report.fine_amount = fine_amount
            locked_report.fine_ledger_entry = ledger_entry
            locked_report.fined_at = timezone.now()
            locked_report.save()

        updated_balance = get_employee_balance(employee)

        serializer = self.get_serializer(locked_report, context={'request': request})
        return Response({
            'message': f'Successfully fined {employee.name} ₹{fine_amount} for damaged stock.',
            'report': serializer.data,
            'employee_balance': str(updated_balance),
            'ledger_entry_id': ledger_entry.id,
        }, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='no-fine')
    def no_fine(self, request, pk=None):
        """
        Marks this broken item incident as 'No Fine' (Store Loss).
        The financial cost is 100% absorbed as an operational write-off loss by the store
        without charging or deducting anything from employee payroll/ledger.
        """
        report = self.get_object()

        if report.is_fined:
            emp_name = report.fined_employee.name if report.fined_employee else "an employee"
            return Response(
                {
                    'error': f'Cannot mark as No Fine: this incident has already been fined to {emp_name} for ₹{report.fine_amount}.'
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        member = get_current_staff(request)
        actor_name = getattr(member, 'name', '') or str(request.user)

        with transaction.atomic():
            locked_report = BrokenItemReport.objects.select_for_update().get(pk=report.pk)
            if locked_report.is_fined:
                return Response({'error': 'This report was already fined by another session.'}, status=status.HTTP_400_BAD_REQUEST)

            locked_report.is_waived = True
            locked_report.waived_at = timezone.now()
            locked_report.waived_by = actor_name
            locked_report.save()

        serializer = self.get_serializer(locked_report, context={'request': request})
        return Response({
            'message': f'Marked as Store Loss. No fine charged to employees for {locked_report.item.name}.',
            'report': serializer.data,
        }, status=status.HTTP_200_OK)


class CustomerViewSet(viewsets.ModelViewSet):
    """
    Customer profiles directory and purchase history tracking.
    Enforces store branch location filtering so each branch only accesses its own customers.
    """
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    pagination_class = OptionalPageNumberPagination

    def get_queryset(self):
        qs = super().get_queryset()
        
        # 1. Location / Branch Filter
        staff_member = getattr(self.request, 'staff_member', None)
        store_param = (
            self.request.query_params.get('store') or
            self.request.query_params.get('store_id') or
            ''
        ).strip()

        effective_store_id = None
        if staff_member and not staff_member.is_owner and staff_member.store_id:
            effective_store_id = staff_member.store_id
        elif store_param and store_param.lower() not in ('all', 'all_stores', '0', ''):
            effective_store_id = store_param

        if effective_store_id:
            qs = qs.filter(
                Q(store_id=effective_store_id) |
                Q(sale_orders__store_id=effective_store_id)
            ).distinct()

        # 2. Text Search Filter
        search = (
            self.request.query_params.get('search') or
            self.request.query_params.get('q') or
            ''
        ).strip()

        if search:
            qs = qs.filter(
                Q(name__icontains=search) |
                Q(phone__icontains=search) |
                Q(email__icontains=search)
            )

        # 3. Sorting
        sort = (
            self.request.query_params.get('sort') or
            self.request.query_params.get('ordering') or
            ''
        ).strip()

        if sort in ('most_purchases', 'total_spent', '-total_spent'):
            qs = qs.order_by('-total_spent', '-total_purchases_count')
        elif sort in ('frequently_bought', 'orders_count', '-total_purchases_count'):
            qs = qs.order_by('-total_purchases_count', '-total_spent')
        elif sort in ('recent', 'recently_active', 'last_purchase', '-last_purchase_date'):
            qs = qs.order_by(F('last_purchase_date').desc(nulls_last=True), '-created_at')
        elif sort in ('name', 'name_asc'):
            qs = qs.order_by('name', 'phone')
        elif sort in ('name_desc', '-name'):
            qs = qs.order_by('-name')
        elif sort in ('newest', '-created_at'):
            qs = qs.order_by('-created_at')
        else:
            # Default sorting: Recently Active (Last Visit / Purchase, nulls last)
            qs = qs.order_by(F('last_purchase_date').desc(nulls_last=True), '-created_at')

        return qs

    @action(detail=False, methods=['get'], url_path='summary-metrics')
    def summary_metrics(self, request):
        """
        Computes accurate directory-wide aggregate totals for customers (lifetime spend, orders, dues, etc.)
        scoped to the active store/branch and search criteria, enabling true server-side lazy pagination
        without losing accurate top-level summary KPI metrics.
        """
        qs = self.get_queryset()

        from django.db.models import Sum, Count, Q
        agg = qs.aggregate(
            total_customers=Count('id'),
            total_spent=Sum('total_spent'),
            total_orders=Sum('total_purchases_count'),
            repeat_customers=Count('id', filter=Q(total_purchases_count__gt=1))
        )

        # Calculate outstanding dues for this customer set
        cust_ids = qs.values_list('id', flat=True)
        dues_agg = SaleOrder.objects.filter(
            customer_id__in=cust_ids,
            status__in=['completed', 'pending_sync'],
            balance_due__gt=0
        ).aggregate(
            total_dues=Sum('balance_due'),
            debtor_count=Count('customer_id', distinct=True)
        )

        total_cust = agg['total_customers'] or 0
        tot_rev = float(agg['total_spent'] or 0)
        tot_orders = agg['total_orders'] or 0
        avg_order_val = round(tot_rev / tot_orders, 2) if tot_orders > 0 else 0.0
        rep_cust = agg['repeat_customers'] or 0
        tot_dues = float(dues_agg['total_dues'] or 0)
        debtors = dues_agg['debtor_count'] or 0

        return Response({
            'total_customers_count': total_cust,
            'total_revenue': tot_rev,
            'total_orders_count': tot_orders,
            'avg_order_value': avg_order_val,
            'repeat_customers_count': rep_cust,
            'total_customer_dues': tot_dues,
            'customers_with_dues_count': debtors,
        })

    def perform_create(self, serializer):
        # Auto-bind store if not explicitly given
        staff_member = getattr(self.request, 'staff_member', None)
        store_param = (
            self.request.query_params.get('store') or
            self.request.query_params.get('store_id') or
            ''
        ).strip()

        store = serializer.validated_data.get('store')
        if not store:
            if staff_member and staff_member.store:
                serializer.save(store=staff_member.store)
                return
            elif store_param and store_param.isdigit():
                from .models import Store
                target_store = Store.objects.filter(id=int(store_param)).first()
                if target_store:
                    serializer.save(store=target_store)
                    return
        serializer.save()

    @action(detail=True, methods=['get'])
    def history(self, request, pk=None):
        """Returns full list of sales orders and line items for this customer."""
        customer = self.get_object()
        orders = customer.sale_orders.prefetch_related('items', 'payments').all()
        start_time = parse_filter_datetime(request.query_params.get('start_time'))
        end_time = parse_filter_datetime(request.query_params.get('end_time'))
        if start_time:
            orders = orders.filter(created_at__gte=start_time)
        if end_time:
            orders = orders.filter(created_at__lte=end_time)
        orders = orders.order_by('-created_at')
        serializer = SaleOrderSerializer(orders, many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def lookup(self, request):
        """Fast lookup endpoint for cashier phone / name autocomplete in POS filtered by branch location."""
        q = request.query_params.get('q', '').strip()
        phone = request.query_params.get('phone', '').strip()
        store_param = (
            request.query_params.get('store') or
            request.query_params.get('store_id') or
            ''
        ).strip()

        staff_member = getattr(request, 'staff_member', None)
        effective_store_id = None
        if staff_member and not staff_member.is_owner and staff_member.store_id:
            effective_store_id = staff_member.store_id
        elif store_param and store_param.lower() not in ('all', 'all_stores', '0', ''):
            effective_store_id = store_param

        qs = Customer.objects.all()
        if effective_store_id:
            qs = qs.filter(
                Q(store_id=effective_store_id) |
                Q(sale_orders__store_id=effective_store_id)
            ).distinct()

        if phone:
            qs = qs.filter(phone__icontains=phone)
        elif q:
            qs = qs.filter(Q(phone__icontains=q) | Q(name__icontains=q))
        else:
            return Response([])

        serializer = CustomerSerializer(qs[:10], many=True, context={'request': request})
        return Response(serializer.data)

    @action(detail=True, methods=['post'])
    def assign_card(self, request, pk=None):
        """Assign RFID VIP Card to customer with initial credit loaded."""
        from django.utils import timezone
        from decimal import Decimal
        from django.db import transaction

        serializer = VIPCardAssignSerializer(data=request.data, context={'customer_id': pk})
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        card_uid = serializer.validated_data['card_uid']
        initial_credit = Decimal(str(serializer.validated_data.get('initial_credit', 500.00)))
        payment_method = serializer.validated_data.get('payment_method', 'cash')
        staff_member = getattr(request, 'staff_member', None)

        with transaction.atomic():
            customer = Customer.objects.select_for_update().get(pk=pk)
            customer.vip_card_uid = card_uid
            customer.vip_card_balance = initial_credit
            customer.vip_card_issued_at = timezone.now()
            customer.vip_card_status = 'active'
            customer.save()

            effective_store = customer.store or (staff_member.store if staff_member else None)

            VIPCardTransaction.objects.create(
                customer=customer,
                store=effective_store,
                card_uid=card_uid,
                transaction_type=VIPCardTransaction.TYPE_ISSUE,
                amount=initial_credit,
                balance_after=initial_credit,
                payment_method=payment_method,
                notes=f"VIP Card Issued with initial ₹{initial_credit} credits ({payment_method.upper()})"
            )

        return Response(CustomerSerializer(customer, context={'request': request}).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    def detach_card(self, request, pk=None):
        """Detach / remove RFID VIP Card from customer."""
        from decimal import Decimal
        from django.db import transaction

        with transaction.atomic():
            customer = Customer.objects.select_for_update().get(pk=pk)
            old_card_uid = customer.vip_card_uid
            old_balance = customer.vip_card_balance or Decimal('0.00')

            customer.vip_card_uid = None
            customer.vip_card_balance = Decimal('0.00')
            customer.vip_card_status = 'inactive'
            customer.save()

            if old_card_uid:
                staff_member = getattr(request, 'staff_member', None)
                effective_store = customer.store or (staff_member.store if staff_member else None)
                VIPCardTransaction.objects.create(
                    customer=customer,
                    store=effective_store,
                    card_uid=old_card_uid,
                    transaction_type=VIPCardTransaction.TYPE_REFUND,
                    amount=old_balance,
                    balance_after=Decimal('0.00'),
                    notes=f"VIP Card ({old_card_uid}) detached from customer"
                )

        return Response(CustomerSerializer(customer, context={'request': request}).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    def recharge_card(self, request, pk=None):
        """Recharge customer VIP Card balance with specified credit amount."""
        from decimal import Decimal
        from django.db import transaction

        serializer = VIPCardRechargeSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        amount = Decimal(str(serializer.validated_data['amount']))
        payment_method = serializer.validated_data.get('payment_method', 'cash')
        notes = serializer.validated_data.get('notes', 'Card recharge')

        with transaction.atomic():
            customer = Customer.objects.select_for_update().get(pk=pk)
            if not customer.vip_card_uid or customer.vip_card_status != 'active':
                return Response(
                    {"error": "Customer does not have an active VIP Card to recharge."},
                    status=status.HTTP_400_BAD_REQUEST
                )

            customer.vip_card_balance = (customer.vip_card_balance + amount).quantize(Decimal('0.01'))
            customer.save(update_fields=['vip_card_balance'])

            staff_member = getattr(request, 'staff_member', None)
            effective_store = customer.store or (staff_member.store if staff_member else None)

            VIPCardTransaction.objects.create(
                customer=customer,
                store=effective_store,
                card_uid=customer.vip_card_uid,
                transaction_type=VIPCardTransaction.TYPE_RECHARGE,
                amount=amount,
                balance_after=customer.vip_card_balance,
                payment_method=payment_method,
                notes=notes
            )

        return Response(CustomerSerializer(customer, context={'request': request}).data, status=status.HTTP_200_OK)

    @action(detail=False, methods=['get'], url_path='inspect-card')
    def inspect_card(self, request):
        """Universal Card Inspection endpoint: checks ownership across both Employees and Customers."""
        from .card_service import inspect_card_ownership
        card_uid = request.query_params.get('card_uid', '').strip()
        data = inspect_card_ownership(card_uid)
        return Response(data, status=status.HTTP_200_OK if data.get('success') else status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['get'])
    def lookup_card(self, request):
        """Lookup customer by RFID Card UID."""
        card_uid = request.query_params.get('card_uid', '').strip()
        if not card_uid:
            return Response({"error": "card_uid query parameter is required."}, status=status.HTTP_400_BAD_REQUEST)

        customer = Customer.objects.filter(vip_card_uid__iexact=card_uid).first()
        if not customer:
            return Response({"error": f"No customer found with RFID Card UID '{card_uid}'."}, status=status.HTTP_404_NOT_FOUND)

        return Response(CustomerSerializer(customer, context={'request': request}).data)

    @action(detail=True, methods=['get'])
    def vip_transactions(self, request, pk=None):
        """Audit history of VIP card issuance, recharges, debits for this customer."""
        customer = self.get_object()
        transactions = customer.vip_transactions.all()
        start_time = parse_filter_datetime(request.query_params.get('start_time'))
        end_time = parse_filter_datetime(request.query_params.get('end_time'))
        if start_time:
            transactions = transactions.filter(created_at__gte=start_time)
        if end_time:
            transactions = transactions.filter(created_at__lte=end_time)
        transactions = transactions.order_by('-created_at')
        serializer = VIPCardTransactionSerializer(transactions, many=True, context={'request': request})
        return Response(serializer.data)


class SaleOrderViewSet(viewsets.ModelViewSet):
    """
    Point of Sale sales orders and billing checkout endpoint.
    """
    queryset = SaleOrder.objects.prefetch_related('items', 'items__item', 'payments', 'edit_logs').select_related('store', 'customer', 'cashier').all()
    serializer_class = SaleOrderSerializer
    pagination_class = OptionalPageNumberPagination

    def get_queryset(self):
        qs = super().get_queryset()
        from accounting.services import parse_store_filter_ids
        store_param = self.request.query_params.get('store') or self.request.query_params.get('store_id')
        store_list = self.request.query_params.getlist('store') or self.request.query_params.getlist('stores')
        target_store_ids = parse_store_filter_ids(store_param, store_list)
        if target_store_ids is not None:
            qs = qs.filter(store_id__in=target_store_ids)

        customer_id = self.request.query_params.get('customer')
        if customer_id:
            qs = qs.filter(customer_id=customer_id)

        item_filter = self.request.query_params.get('item') or self.request.query_params.get('item_id')
        if item_filter:
            qs = qs.filter(items__item_id=item_filter).distinct()

        cashier_id = self.request.query_params.get('cashier') or self.request.query_params.get('cashier_id')
        if cashier_id:
            qs = qs.filter(cashier_id=cashier_id)

        since = self.request.query_params.get('since') or self.request.query_params.get('created_at__gte') or self.request.query_params.get('start_date')
        if since:
            since_str = str(since).strip()
            if len(since_str) == 10:
                qs = qs.filter(created_at__date__gte=since_str)
            else:
                dt = parse_filter_datetime(since_str)
                if dt:
                    qs = qs.filter(created_at__gte=dt)
                else:
                    qs = qs.filter(created_at__gte=since)

        until = self.request.query_params.get('until') or self.request.query_params.get('created_at__lte') or self.request.query_params.get('end_date')
        if until:
            until_str = str(until).strip()
            if len(until_str) == 10:
                qs = qs.filter(created_at__date__lte=until_str)
            else:
                dt = parse_filter_datetime(until_str)
                if dt:
                    qs = qs.filter(created_at__lte=dt)
                else:
                    qs = qs.filter(created_at__lte=until)

        phone = self.request.query_params.get('phone')
        if phone:
            qs = qs.filter(customer_phone__icontains=phone)

        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(
                Q(invoice_number__icontains=search) |
                Q(customer_phone__icontains=search) |
                Q(customer_name__icontains=search) |
                Q(customer_display_name__icontains=search) |
                Q(cashier_name__icontains=search) |
                Q(notes__icontains=search) |
                Q(items__item_name__icontains=search) |
                Q(items__item_uid__icontains=search)
            ).distinct()

        # Dedicated product search by name or UID
        product_query = self.request.query_params.get('product_query', '').strip()
        if product_query:
            qs = qs.filter(
                Q(items__item_name__icontains=product_query) |
                Q(items__item_uid__icontains=product_query)
            ).distinct()

        # Section filter (by Section ID)
        section_id = self.request.query_params.get('section') or self.request.query_params.get('section_id')
        if section_id and section_id != 'all':
            qs = qs.filter(items__item__section_id=section_id).distinct()

        # Supplier filter (by Supplier ID)
        supplier_id = self.request.query_params.get('supplier') or self.request.query_params.get('supplier_id')
        if supplier_id and supplier_id != 'all':
            qs = qs.filter(items__item__supplier_id=supplier_id).distinct()

        # Category / Subcategory filter
        category_id = self.request.query_params.get('category') or self.request.query_params.get('category_id')
        if category_id and category_id != 'all':
            qs = qs.filter(
                Q(items__item__subcategories__category_id=category_id) |
                Q(items__item__primary_subcategory__category_id=category_id)
            ).distinct()

        subcategory_id = self.request.query_params.get('subcategory') or self.request.query_params.get('subcategory_id')
        if subcategory_id and subcategory_id != 'all':
            qs = qs.filter(
                Q(items__item__subcategories__id=subcategory_id) |
                Q(items__item__primary_subcategory_id=subcategory_id)
            ).distinct()

        # Payment method filter (supports 'partial' alias for pending dues)
        payment_method = self.request.query_params.get('payment_method', '').strip().lower()
        if payment_method and payment_method != 'all':
            if payment_method == 'partial':
                qs = qs.filter(
                    Q(payment_method='partial') | Q(balance_due__gt=Decimal('0.00'))
                )
            else:
                qs = qs.filter(payment_method__iexact=payment_method)

        # Order status filter: 'completed', 'returned', 'dues', 'partial'
        order_status = self.request.query_params.get('order_status', '').strip().lower()
        if order_status and order_status != 'all':
            return_cond = (Q(invoice_number__startswith='RET-') | Q(status='refunded') | ~Q(return_reference='')) & ~Q(is_exchange=True) & ~Q(invoice_number__startswith='EXC-')
            if order_status == 'completed':
                qs = qs.filter(status='completed', balance_due__lte=Decimal('0.00')).exclude(return_cond)
            elif order_status in ('returned', 'refunded'):
                qs = qs.filter(return_cond)
            elif order_status == 'dues':
                qs = qs.filter(
                    Q(balance_due__gt=Decimal('0.00')) | Q(payment_method='partial')
                )

        # Is-return flag filter
        is_return_param = self.request.query_params.get('is_return', '').strip().lower()
        pure_return_q = (Q(invoice_number__startswith='RET-') | Q(status='refunded') | ~Q(return_reference='')) & ~Q(is_exchange=True) & ~Q(invoice_number__startswith='EXC-')
        if is_return_param in ('true', '1', 'yes'):
            qs = qs.filter(pure_return_q)
        elif is_return_param in ('false', '0', 'no'):
            qs = qs.exclude(pure_return_q)

        # Cashier name filter
        cashier_name = self.request.query_params.get('cashier_name', '').strip()
        if cashier_name and cashier_name != 'all':
            qs = qs.filter(cashier_name__iexact=cashier_name)

        current_shift = self.request.query_params.get('current_shift')
        if current_shift in ['true', 'True', '1']:
            shift_store_id = target_store_ids[0] if (target_store_ids and len(target_store_ids) == 1) else None
            if not shift_store_id:
                staff_member = getattr(self.request, 'staff_member', None)
                if staff_member and staff_member.store:
                    shift_store_id = staff_member.store.id
                else:
                    first_store = Store.objects.first()
                    shift_store_id = first_store.id if first_store else None

            if not shift_store_id:
                return qs.none()

            shift_id_param = self.request.query_params.get('register_shift') or self.request.query_params.get('shift_id')
            cashier_param = self.request.query_params.get('cashier') or self.request.query_params.get('cashier_id')
            staff_member = getattr(self.request, 'staff_member', None) or get_current_staff(self.request)

            open_shift = None
            if shift_id_param:
                open_shift = DailyRegisterShift.objects.filter(pk=shift_id_param).first()
            elif cashier_param:
                open_shift = DailyRegisterShift.objects.filter(
                    store_id=shift_store_id,
                    status=DailyRegisterShift.STATUS_OPEN,
                    cashier_id=cashier_param
                ).order_by('-opened_at').first()
                if not open_shift:
                    open_shift = DailyRegisterShift.objects.filter(
                        Q(store_id=shift_store_id, status=DailyRegisterShift.STATUS_OPEN) &
                        (Q(cashier__staff_id__iexact=str(cashier_param)) | Q(cashier_name__iexact=str(cashier_param)))
                    ).order_by('-opened_at').first()
            elif staff_member:
                open_shift = DailyRegisterShift.objects.filter(
                    store_id=shift_store_id,
                    status=DailyRegisterShift.STATUS_OPEN,
                    cashier=staff_member
                ).order_by('-opened_at').first()

            # Backward compatibility fallback to store's latest open shift
            if not open_shift:
                open_shift = DailyRegisterShift.objects.filter(
                    store_id=shift_store_id,
                    status=DailyRegisterShift.STATUS_OPEN
                ).order_by('-opened_at').first()

            if not open_shift:
                return qs.none()

            qs = qs.filter(created_at__gte=open_shift.opened_at)
            if open_shift.cashier_id:
                qs = qs.filter(cashier_id=open_shift.cashier_id)


        start_time = parse_filter_datetime(self.request.query_params.get('start_time'))
        end_time = parse_filter_datetime(self.request.query_params.get('end_time'))
        if start_time:
            qs = qs.filter(created_at__gte=start_time)
        if end_time:
            qs = qs.filter(created_at__lte=end_time)

        is_due = self.request.query_params.get('is_due')
        if is_due in ['true', 'True', '1']:
            qs = qs.filter(balance_due__gt=Decimal('0.00'), is_fully_paid=False)

        # Respect ordering param from frontend (whitelist to prevent arbitrary field injection)
        ALLOWED_ORDERINGS = {
            'created_at': 'created_at',
            '-created_at': '-created_at',
            'total_amount': 'total_amount',
            '-total_amount': '-total_amount',
            'invoice_number': 'invoice_number',
            '-invoice_number': '-invoice_number',
            'customer_name': 'customer_name',
            '-customer_name': '-customer_name',
            'balance_due': 'balance_due',
            '-balance_due': '-balance_due',
        }
        ordering = self.request.query_params.get('ordering', '-created_at')
        safe_ordering = ALLOWED_ORDERINGS.get(ordering, '-created_at')

        return qs.order_by(safe_ordering)

    def destroy(self, request, *args, **kwargs):
        """
        Deletes a SaleOrder and reverses all associated side-effects:
        - Reverses inventory deductions via StockMovement ledger and recalculates Item.quantity.
        - Deletes StockMovement ledger entries created specifically for this sale.
        - Adjusts Customer total_spent and total_purchases_count (decrements by 1).
        - Reverses VIP Card debits / restores VIP Card credit balance.
        - Enforces Shift Immutability Rule: only orders belonging to an open shift can be deleted.
        """
        from django.db import transaction
        from django.db.models import Sum
        from inventory.models import StockMovement, DailyRegisterShift, VIPCardTransaction

        order = self.get_object()

        # 1. Enforce Shift Immutability & Return Safety Rules
        if (order.invoice_number and order.invoice_number.startswith('RET-')) or order.return_reference or order.status == 'refunded':
            return Response(
                {"error": "Return / refund invoices cannot be deleted directly."},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Check if any return orders have already been processed against this sale order
        existing_returns = SaleOrder.objects.filter(return_reference=order.invoice_number)
        if existing_returns.exists():
            return Response(
                {"error": f"Cannot delete invoice #{order.invoice_number} because return/refund orders ({', '.join(existing_returns.values_list('invoice_number', flat=True)[:3])}) have already been processed against it. Deleting it would cause inventory & financial inconsistency."},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Check if any line items have returned_quantity > 0
        has_returned_items = order.items.filter(returned_quantity__gt=0).exists()
        if has_returned_items:
            return Response(
                {"error": f"Cannot delete invoice #{order.invoice_number} because items from this invoice have already been returned."},
                status=status.HTTP_400_BAD_REQUEST
            )

        open_shift = DailyRegisterShift.objects.filter(
            store=order.store,
            status=DailyRegisterShift.STATUS_OPEN
        ).order_by('-opened_at').first()

        if not open_shift or order.created_at < open_shift.opened_at:
            return Response(
                {"error": "This invoice belongs to a closed register shift and is permanently locked/immutable."},
                status=status.HTTP_400_BAD_REQUEST
            )

        with transaction.atomic():
            # 2. Collect affected items from line items
            line_items = list(order.items.select_related('item').all())
            affected_items = set()
            for line in line_items:
                if line.item:
                    affected_items.add(line.item)

            # 3. Find and delete all StockMovement entries tied to this invoice
            stock_movements = list(StockMovement.objects.filter(
                note__icontains=order.invoice_number,
                reason=StockMovement.REASON_SALE
            ))
            for sm in stock_movements:
                if sm.item:
                    affected_items.add(sm.item)
                sm.delete()

            # 4. Recalculate Item.quantity strictly from StockMovement ledger sum for each affected item
            for item_obj in affected_items:
                total_stock = StockMovement.objects.filter(item=item_obj).aggregate(total=Sum('change'))['total'] or 0
                item_obj.quantity = max(0, total_stock)
                item_obj.save(update_fields=['quantity', 'updated_at'])

            # 5. Reverse Customer total_spent and purchases count
            customer = order.customer
            if customer:
                current_spent = customer.total_spent or Decimal('0.00')
                customer.total_spent = max(Decimal('0.00'), current_spent - order.total_amount).quantize(Decimal('0.01'))
                customer.total_purchases_count = max(0, (customer.total_purchases_count or 1) - 1)

                # 6. Reverse VIP Card debits if order was paid via VIP Card
                if order.payment_method == SaleOrder.PAYMENT_VIP_CARD and order.total_amount > Decimal('0.00'):
                    customer.vip_card_balance = (customer.vip_card_balance + order.total_amount).quantize(Decimal('0.01'))
                    if order.vip_discount_amount and order.vip_discount_amount > Decimal('0.00'):
                        customer.total_vip_savings = max(
                            Decimal('0.00'),
                            (customer.total_vip_savings or Decimal('0.00')) - order.vip_discount_amount
                        ).quantize(Decimal('0.01'))

                    VIPCardTransaction.objects.create(
                        customer=customer,
                        store=order.store,
                        card_uid=order.vip_card_uid or customer.vip_card_uid,
                        transaction_type=VIPCardTransaction.TYPE_REFUND,
                        amount=order.total_amount,
                        balance_after=customer.vip_card_balance,
                        notes=f"Sale Deleted Reversal #{order.invoice_number}"
                    )

                customer.save()

            # 7. Delete the SaleOrder (cascades payments and items)
            invoice_num = order.invoice_number
            order.delete()

        return Response(
            {"message": f"Sale invoice #{invoice_num} has been deleted and all ledger entries and inventory stocks were reversed."},
            status=status.HTTP_200_OK
        )

    @action(detail=False, methods=['post'], url_path='checkout')
    def checkout(self, request):
        """
        Executes an atomic POS checkout:
        - Validates sufficient stock for all line items.
        - Enforces strictly non-negative stock (rejects if 0 or insufficient stock).
        - Automatically creates/updates customer profile.
        - Decrements inventory stock and creates immutable StockMovement records.
        """
        serializer = CheckoutSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        sale_order = serializer.save()
        output_serializer = SaleOrderSerializer(sale_order, context={'request': request})
        return Response(output_serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='record-payment')
    def record_payment(self, request, pk=None):
        """
        Records a partial payment settlement for an existing SaleOrder.
        Reduces balance_due, increments amount_paid, and logs an OrderPaymentTransaction.
        """
        from django.db import transaction
        order = self.get_object()

        raw_amt = request.data.get('amount')
        if raw_amt is None:
            return Response({'error': 'Payment amount is required.'}, status=status.HTTP_400_BAD_REQUEST)
        
        try:
            pay_amount = Decimal(str(raw_amt)).quantize(Decimal('0.01'))
        except Exception:
            return Response({'error': 'Invalid payment amount specified.'}, status=status.HTTP_400_BAD_REQUEST)

        if pay_amount <= Decimal('0.00'):
            return Response({'error': 'Payment amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)

        if pay_amount > order.balance_due:
            return Response(
                {'error': f"Amount ₹{pay_amount} exceeds current outstanding due of ₹{order.balance_due}."},
                status=status.HTTP_400_BAD_REQUEST
            )

        pay_method = (request.data.get('payment_method') or 'cash').strip().lower()
        if pay_method not in ['cash', 'upi', 'card', 'bank_transfer', 'other']:
            pay_method = 'cash'

        notes = request.data.get('notes', '').strip()
        ref = request.data.get('transaction_reference', '').strip()

        staff_member = get_current_staff(request)
        collected_by_name = staff_member.name if staff_member else (request.data.get('collected_by_name') or 'Staff')

        with transaction.atomic():
            tx = OrderPaymentTransaction.objects.create(
                order=order,
                store=order.store,
                amount=pay_amount,
                payment_method=pay_method,
                collected_by=staff_member,
                collected_by_name=collected_by_name,
                transaction_reference=ref,
                notes=notes or f"Due settlement for Invoice #{order.invoice_number}"
            )

            new_amount_paid = (order.amount_paid + pay_amount).quantize(Decimal('0.01'))
            new_balance_due = max(Decimal('0.00'), order.total_amount - new_amount_paid).quantize(Decimal('0.01'))
            order.amount_paid = new_amount_paid
            order.balance_due = new_balance_due

            if new_balance_due <= Decimal('0.00'):
                order.is_fully_paid = True
                order.status = SaleOrder.STATUS_COMPLETED
            else:
                order.is_fully_paid = False
                order.status = SaleOrder.STATUS_PARTIAL

            order.save(update_fields=['amount_paid', 'balance_due', 'is_fully_paid', 'status', 'updated_at'])

        return Response({
            'message': f"Payment of ₹{pay_amount} recorded successfully.",
            'order': SaleOrderSerializer(order, context={'request': request}).data,
            'payment_transaction': {
                'id': tx.id,
                'amount': str(tx.amount),
                'payment_method': tx.payment_method,
                'collected_by_name': tx.collected_by_name,
                'created_at': tx.created_at,
            }
        }, status=status.HTTP_200_OK)

    @action(detail=True, methods=['patch'], url_path='update-customer')
    def update_customer(self, request, pk=None):
        """
        Safely re-assigns the Customer on a SaleOrder to a different phone number.

        Logic:
        - Validates the order is in an open shift (immutability guard).
        - If phone is unchanged, only updates customer_name on the order and Customer record.
        - If phone changes:
            1. Looks up / creates the new Customer record.
            2. Reverses the order's financial contribution from the old Customer.
            3. Deletes the old Customer if it was a "ghost" (auto-created by this order alone,
               no VIP card, no other orders).
            4. Adds the order's contribution to the new Customer.
            5. Updates order.customer FK, order.customer_phone, order.customer_name.
        - VIP card payment orders are blocked (card debit is permanently tied to original customer).
        All writes are wrapped in a single atomic transaction with row-level locks.
        """
        from django.db import transaction as db_transaction
        from .serializers import SaleOrderSerializer as _SaleOrderSerializer
        from .models import Customer as _Customer

        order = self.get_object()

        # --- Gate 1: shift immutability ---
        serializer_check = SaleOrderSerializer(order, context={'request': request})
        if not serializer_check.get_is_editable(order):
            return Response(
                {'error': 'This invoice belongs to a closed register shift and is permanently locked/immutable.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # --- Gate 2: return/exchange orders are always locked ---
        if (
            (order.invoice_number and order.invoice_number.startswith('RET-'))
            or order.return_reference
            or order.status == 'refunded'
        ):
            return Response(
                {'error': 'Return / refund invoices cannot have their customer changed.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # --- Gate 3: VIP card orders cannot be re-assigned ---
        if order.payment_method == SaleOrder.PAYMENT_VIP_CARD:
            return Response(
                {
                    'error': (
                        'VIP card orders cannot have their customer changed — '
                        'the card debit is permanently tied to the original customer. '
                        'Delete and recreate the order if the wrong customer was selected.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        # --- Validate incoming payload ---
        input_serializer = OrderCustomerUpdateSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        new_phone = input_serializer.validated_data['customer_phone']   # already cleaned 10-digit str
        new_name = input_serializer.validated_data.get('customer_name', '').strip()

        old_phone = order.customer_phone

        with db_transaction.atomic():
            # ----------------------------------------------------------------
            # CASE A: Phone unchanged — name-only update
            # ----------------------------------------------------------------
            if new_phone == old_phone:
                if new_name:
                    order.customer_name = new_name
                    order.save(update_fields=['customer_name', 'updated_at'])

                    # Mirror the name onto the linked Customer record if it exists
                    if order.customer_id:
                        _Customer.objects.filter(pk=order.customer_id).update(name=new_name)

                return Response(
                    SaleOrderSerializer(order, context={'request': request}).data,
                    status=status.HTTP_200_OK
                )

            # ----------------------------------------------------------------
            # CASE B: Phone changed — full customer re-assignment
            # ----------------------------------------------------------------

            # Lock old customer with select_for_update to prevent concurrent mutation
            old_customer = None
            if order.customer_id:
                old_customer = _Customer.objects.select_for_update().filter(pk=order.customer_id).first()

            # Resolve or create new customer (also locked)
            new_customer, was_created = _Customer.objects.select_for_update().get_or_create(
                phone=new_phone,
                defaults={
                    'name': new_name,
                    'store': order.store,
                }
            )

            # --- Reverse old customer's stats ---
            if old_customer is not None:
                old_customer.total_spent = max(
                    Decimal('0.00'),
                    (old_customer.total_spent or Decimal('0.00')) - (order.total_amount or Decimal('0.00'))
                ).quantize(Decimal('0.01'))
                old_customer.total_purchases_count = max(
                    0, (old_customer.total_purchases_count or 1) - 1
                )
                old_customer.save(update_fields=['total_spent', 'total_purchases_count', 'updated_at'])

                # Delete ghost customers: auto-created by this order alone, no other orders, no VIP card
                other_orders_count = SaleOrder.objects.filter(
                    customer=old_customer
                ).exclude(pk=order.pk).count()
                is_ghost = (other_orders_count == 0 and not old_customer.vip_card_uid)
                if is_ghost:
                    old_customer.delete()

            # --- Update new customer's stats ---
            if new_name and not new_customer.name:
                new_customer.name = new_name
            elif new_name:
                # If a name was explicitly supplied, update it
                new_customer.name = new_name

            new_customer.total_purchases_count = (new_customer.total_purchases_count or 0) + 1
            new_customer.total_spent = (
                (new_customer.total_spent or Decimal('0.00')) + (order.total_amount or Decimal('0.00'))
            ).quantize(Decimal('0.01'))
            if not new_customer.last_purchase_date:
                new_customer.last_purchase_date = order.created_at or timezone.now()
            if not new_customer.store_id:
                new_customer.store = order.store
            new_customer.save()

            # --- Patch order fields ---
            order.customer = new_customer
            order.customer_phone = new_phone
            order.customer_name = new_name or new_customer.name
            order.save(update_fields=['customer', 'customer_phone', 'customer_name', 'updated_at'])

        return Response(
            SaleOrderSerializer(order, context={'request': request}).data,
            status=status.HTTP_200_OK
        )

    @action(detail=True, methods=['patch'], url_path='edit-bill')
    def edit_bill(self, request, pk=None):
        """
        Admin / Owner ONLY endpoint to edit a past SaleOrder safely and atomically using an immutable-log model:
        - Preserves the original SaleOrder intact at its original timestamp & color, marking only is_superseded=True.
        - Creates a NEW amended SaleOrder entry at the current timestamp (is_edited_bill=True, edited_from=order)
          sharing all unchanged details from the original order except for the modifications.
        - Synchronizes Inventory Stock (StockMovement deltas), Customer balances, Payments, Closed Register Shifts,
          and writes an immutable SaleOrderEditLog.
        """
        from django.db import transaction as db_transaction
        from django.db.models import Sum
        from staff.permissions import is_bill_admin

        staff = get_current_staff(request)
        if not staff:
            return Response({'error': 'Authentication required.'}, status=status.HTTP_401_UNAUTHORIZED)
        if not is_bill_admin(staff):
            return Response(
                {'error': 'Permission denied: Only Admin or Owner accounts can edit past bills.'},
                status=status.HTTP_403_FORBIDDEN
            )

        order = self.get_object()

        # Guardrails: return/refund/cancelled/already-superseded orders cannot be forked/edited directly
        if order.is_superseded:
            target_inv = order.superseded_by.invoice_number if order.superseded_by else 'newer edited version'
            return Response(
                {'error': f'This bill has already been edited into {target_inv}. Please edit the latest version instead.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if (
            (order.invoice_number and order.invoice_number.startswith('RET-'))
            or order.return_reference
            or order.status in (SaleOrder.STATUS_REFUNDED, SaleOrder.STATUS_CANCELLED)
        ):
            return Response(
                {'error': 'Return, refund, or cancelled bills cannot be edited directly.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        reason = (request.data.get('reason') or '').strip()
        if not reason:
            return Response(
                {'error': 'A reason explaining the past bill modification is mandatory.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        def _snapshot(ord_obj):
            return {
                'customer_name': ord_obj.customer_name,
                'customer_phone': ord_obj.customer_phone,
                'customer_gst_number': ord_obj.customer_gst_number,
                'payment_method': ord_obj.payment_method,
                'initial_payment_method': ord_obj.initial_payment_method,
                'split_cash_amount': str(ord_obj.split_cash_amount),
                'split_upi_amount': str(ord_obj.split_upi_amount),
                'subtotal': str(ord_obj.subtotal),
                'discount_amount': str(ord_obj.discount_amount),
                'tax_amount': str(ord_obj.tax_amount),
                'total_amount': str(ord_obj.total_amount),
                'amount_paid': str(ord_obj.amount_paid),
                'balance_due': str(ord_obj.balance_due),
                'status': ord_obj.status,
                'notes': ord_obj.notes,
                'items': [
                    {
                        'id': it.id,
                        'item_id': it.item_id,
                        'item_uid': it.item_uid,
                        'item_name': it.item_name,
                        'quantity': it.quantity,
                        'unit_selling_price': str(it.unit_selling_price),
                        'total_price': str(it.total_price),
                    }
                    for it in ord_obj.items.all()
                ]
            }

        def _generate_edited_invoice_number(src_inv: str) -> str:
            base_inv = re.sub(r'-E\d+$', '', src_inv or 'INV')
            prefix = f"{base_inv[:54]}-E"
            seq = 1
            while SaleOrder.objects.filter(invoice_number=f"{prefix}{seq}").exists():
                seq += 1
            return f"{prefix}{seq}"

        with db_transaction.atomic():
            order = SaleOrder.objects.select_for_update().get(pk=order.pk)
            if order.is_superseded:
                return Response({'error': 'Bill was concurrently edited by another admin.'}, status=status.HTTP_409_CONFLICT)

            prev_snapshot = _snapshot(order)

            old_total = Decimal(str(order.total_amount or '0.00'))
            old_payment_method = order.payment_method
            old_customer = Customer.objects.select_for_update().filter(pk=order.customer_id).first() if order.customer_id else None
            old_phone = order.customer_phone or ''

            # Resolve customer & GSTIN
            req_phone = request.data.get('customer_phone')
            req_name = request.data.get('customer_name')
            req_gst = request.data.get('customer_gst_number')
            new_gst = str(req_gst).strip() if req_gst is not None else (order.customer_gst_number or '')

            cleaned_phone = re.sub(r'\D', '', str(req_phone or ''))
            if len(cleaned_phone) == 12 and cleaned_phone.startswith('91'):
                cleaned_phone = cleaned_phone[2:]
            target_phone = cleaned_phone if len(cleaned_phone) == 10 else old_phone
            target_name = str(req_name).strip() if req_name is not None else order.customer_name

            # Validate Line Items BEFORE creating new_order
            incoming_items = request.data.get('items')
            existing_lines = {line.id: line for line in order.items.select_related('item', 'variant', 'hsn_code').all()}
            prepared_lines = []
            affected_items = set()
            old_item_qty_map = {}
            new_item_qty_map = {}
            items_changed = False

            for line in existing_lines.values():
                if line.item_id:
                    old_item_qty_map[line.item_id] = old_item_qty_map.get(line.item_id, 0) + int(line.quantity)
                    affected_items.add(line.item_id)

            new_subtotal = Decimal('0.00')
            if incoming_items is not None:
                if not isinstance(incoming_items, list) or len(incoming_items) == 0:
                    return Response({'error': 'A bill must contain at least one line item.'}, status=status.HTTP_400_BAD_REQUEST)

                kept_line_ids = set()
                for entry in incoming_items:
                    line_id = entry.get('id')
                    try:
                        qty = int(entry.get('quantity', 1))
                        unit_sp = Decimal(str(entry.get('unit_selling_price', '0'))).quantize(Decimal('0.01'))
                    except Exception:
                        return Response({'error': 'Invalid quantity or unit price in line items.'}, status=status.HTTP_400_BAD_REQUEST)

                    if qty <= 0 or unit_sp < Decimal('0.00'):
                        return Response({'error': 'Line item quantity must be positive and price non-negative.'}, status=status.HTTP_400_BAD_REQUEST)

                    line_total = (unit_sp * qty).quantize(Decimal('0.01'))
                    new_subtotal += line_total

                    if line_id and int(line_id) in existing_lines:
                        src_line = existing_lines[int(line_id)]
                        if qty < (src_line.returned_quantity or 0):
                            return Response(
                                {'error': f'Cannot reduce "{src_line.item_name}" below already returned quantity ({src_line.returned_quantity}).'},
                                status=status.HTTP_400_BAD_REQUEST
                            )
                        if src_line.quantity != qty or src_line.unit_selling_price != unit_sp:
                            items_changed = True
                        kept_line_ids.add(src_line.id)
                        prepared_lines.append({
                            'item': src_line.item,
                            'variant': src_line.variant,
                            'variant_name': src_line.variant_name,
                            'item_name': src_line.item_name,
                            'item_uid': src_line.item_uid,
                            'unit_cost_price': src_line.unit_cost_price,
                            'unit_selling_price': unit_sp,
                            'unit_mrp': src_line.unit_mrp,
                            'quantity': qty,
                            'returned_quantity': src_line.returned_quantity,
                            'total_price': line_total,
                            'hsn_code': src_line.hsn_code,
                            'hsn_code_snapshot': src_line.hsn_code_snapshot,
                            'hsn_gst_rate_snapshot': src_line.hsn_gst_rate_snapshot,
                        })
                        if src_line.item_id:
                            new_item_qty_map[src_line.item_id] = new_item_qty_map.get(src_line.item_id, 0) + qty
                            affected_items.add(src_line.item_id)
                    else:
                        items_changed = True
                        cat_item = None
                        cat_item_id = entry.get('item') or entry.get('item_id')
                        if cat_item_id:
                            cat_item = Item.objects.select_for_update().filter(pk=cat_item_id).first()
                        var_obj = ItemVariant.objects.filter(pk=entry.get('variant')).first() if entry.get('variant') else None
                        prepared_lines.append({
                            'item': cat_item,
                            'variant': var_obj,
                            'variant_name': var_obj.name if var_obj else (entry.get('variant_name') or ''),
                            'item_name': (entry.get('item_name') or (cat_item.name if cat_item else 'Item'))[:255],
                            'item_uid': (entry.get('item_uid') or (cat_item.uid if cat_item else 'MANUAL'))[:64],
                            'unit_cost_price': cat_item.cost_price if cat_item else Decimal(str(entry.get('unit_cost_price') or '0.00')),
                            'unit_selling_price': unit_sp,
                            'unit_mrp': cat_item.mrp if cat_item else None,
                            'quantity': qty,
                            'returned_quantity': 0,
                            'total_price': line_total,
                            'hsn_code': cat_item.hsn_code if cat_item else None,
                            'hsn_code_snapshot': (cat_item.hsn_code.code if (cat_item and cat_item.hsn_code) else ''),
                            'hsn_gst_rate_snapshot': (cat_item.hsn_code.gst_rate if (cat_item and cat_item.hsn_code) else None),
                        })
                        if cat_item:
                            new_item_qty_map[cat_item.id] = new_item_qty_map.get(cat_item.id, 0) + qty
                            affected_items.add(cat_item.id)

                for old_id, old_line in existing_lines.items():
                    if old_id not in kept_line_ids:
                        if (old_line.returned_quantity or 0) > 0:
                            return Response(
                                {'error': f'Cannot remove "{old_line.item_name}" because units have already been returned.'},
                                status=status.HTTP_400_BAD_REQUEST
                            )
                        items_changed = True
            else:
                new_subtotal = Decimal(str(order.subtotal or '0.00'))
                for src_line in existing_lines.values():
                    prepared_lines.append({
                        'item': src_line.item,
                        'variant': src_line.variant,
                        'variant_name': src_line.variant_name,
                        'item_name': src_line.item_name,
                        'item_uid': src_line.item_uid,
                        'unit_cost_price': src_line.unit_cost_price,
                        'unit_selling_price': src_line.unit_selling_price,
                        'unit_mrp': src_line.unit_mrp,
                        'quantity': src_line.quantity,
                        'returned_quantity': src_line.returned_quantity,
                        'total_price': src_line.total_price,
                        'hsn_code': src_line.hsn_code,
                        'hsn_code_snapshot': src_line.hsn_code_snapshot,
                        'hsn_gst_rate_snapshot': src_line.hsn_gst_rate_snapshot,
                    })
                    if src_line.item_id:
                        new_item_qty_map[src_line.item_id] = new_item_qty_map.get(src_line.item_id, 0) + int(src_line.quantity)

            # Discount, tax, total
            try:
                discount_amt = Decimal(str(request.data.get('discount_amount', order.discount_amount or '0.00'))).quantize(Decimal('0.01'))
                tax_amt = Decimal(str(request.data.get('tax_amount', order.tax_amount or '0.00'))).quantize(Decimal('0.01'))
            except Exception:
                return Response({'error': 'Invalid discount or tax amount.'}, status=status.HTTP_400_BAD_REQUEST)

            if discount_amt < Decimal('0.00') or tax_amt < Decimal('0.00'):
                return Response({'error': 'Discount and tax cannot be negative.'}, status=status.HTTP_400_BAD_REQUEST)

            vip_disc = Decimal(str(order.vip_discount_amount or '0.00'))
            new_total = max(Decimal('0.00'), new_subtotal - discount_amt - vip_disc + tax_amt).quantize(Decimal('0.01'))
            new_notes = (request.data.get('notes') or '').strip() if 'notes' in request.data else (order.notes or '')

            # Payment calculations
            new_pm = (request.data.get('payment_method') or order.payment_method or 'cash').strip().lower()
            valid_pms = {
                SaleOrder.PAYMENT_CASH, SaleOrder.PAYMENT_UPI, SaleOrder.PAYMENT_CARD,
                SaleOrder.PAYMENT_VIP_CARD, SaleOrder.PAYMENT_SPLIT, SaleOrder.PAYMENT_PARTIAL,
                SaleOrder.PAYMENT_OTHER
            }
            if new_pm not in valid_pms:
                return Response({'error': f'Unsupported payment method: {new_pm}'}, status=status.HTTP_400_BAD_REQUEST)

            subsequent_payments = list(order.payments.exclude(notes__startswith='Initial'))
            subsequent_paid_sum = sum((p.amount for p in subsequent_payments), Decimal('0.00'))

            new_split_cash = Decimal('0.00')
            new_split_upi = Decimal('0.00')
            new_init_pm = ''

            if new_pm == SaleOrder.PAYMENT_SPLIT:
                try:
                    new_split_cash = Decimal(str(request.data.get('split_cash_amount', '0'))).quantize(Decimal('0.01'))
                    new_split_upi = Decimal(str(request.data.get('split_upi_amount', '0'))).quantize(Decimal('0.01'))
                except Exception:
                    return Response({'error': 'Invalid split cash/UPI amounts.'}, status=status.HTTP_400_BAD_REQUEST)
                if new_split_cash < 0 or new_split_upi < 0:
                    return Response({'error': 'Split amounts cannot be negative.'}, status=status.HTTP_400_BAD_REQUEST)
                initial_paid = (new_split_cash + new_split_upi).quantize(Decimal('0.01'))
                if initial_paid + subsequent_paid_sum != new_total and 'amount_paid' not in request.data:
                    if abs((initial_paid + subsequent_paid_sum) - new_total) > Decimal('0.01'):
                        return Response(
                            {'error': f'Split cash (₹{new_split_cash}) + UPI (₹{new_split_upi}) + settlements (₹{subsequent_paid_sum}) must equal total ₹{new_total}.'},
                            status=status.HTTP_400_BAD_REQUEST
                        )
                new_amount_paid = min(new_total, initial_paid + subsequent_paid_sum).quantize(Decimal('0.01'))
            elif new_pm == SaleOrder.PAYMENT_PARTIAL:
                new_init_pm = (request.data.get('initial_payment_method') or order.initial_payment_method or 'cash').strip().lower()
                try:
                    req_paid = Decimal(str(request.data.get('amount_paid', order.amount_paid or '0'))).quantize(Decimal('0.01'))
                except Exception:
                    return Response({'error': 'Invalid amount paid for partial payment.'}, status=status.HTTP_400_BAD_REQUEST)
                new_amount_paid = max(subsequent_paid_sum, min(new_total, req_paid)).quantize(Decimal('0.01'))
                initial_paid = max(Decimal('0.00'), new_amount_paid - subsequent_paid_sum).quantize(Decimal('0.01'))
            else:
                new_amount_paid = new_total
                initial_paid = max(Decimal('0.00'), new_total - subsequent_paid_sum).quantize(Decimal('0.01'))

            new_balance_due = max(Decimal('0.00'), new_total - new_amount_paid).quantize(Decimal('0.01'))
            new_is_fully_paid = (new_balance_due <= Decimal('0.00'))
            new_status = SaleOrder.STATUS_COMPLETED if new_is_fully_paid else SaleOrder.STATUS_PARTIAL

            # Customer & VIP validation/reconciliation
            old_vip_amt = old_total if old_payment_method == SaleOrder.PAYMENT_VIP_CARD else Decimal('0.00')
            new_vip_amt = new_total if new_pm == SaleOrder.PAYMENT_VIP_CARD else Decimal('0.00')

            target_customer = old_customer
            if target_phone != old_phone and target_phone:
                if old_payment_method == SaleOrder.PAYMENT_VIP_CARD or new_pm == SaleOrder.PAYMENT_VIP_CARD:
                    return Response(
                        {'error': 'Cannot reassign customer on a VIP Card paid bill directly. Change payment mode away from VIP Card first.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

            # Create the NEW edited SaleOrder entry at current timestamp
            new_inv = _generate_edited_invoice_number(order.invoice_number)
            new_order = SaleOrder.objects.create(
                invoice_number=new_inv,
                store=order.store,
                cashier=order.cashier,
                cashier_name=order.cashier_name,
                customer=target_customer,
                customer_phone=target_phone,
                customer_name=target_name,
                customer_gst_number=new_gst,
                subtotal=new_subtotal.quantize(Decimal('0.01')),
                tax_amount=tax_amt,
                discount_amount=discount_amt,
                vip_card_uid=order.vip_card_uid,
                vip_discount_amount=vip_disc,
                split_cash_amount=new_split_cash,
                split_upi_amount=new_split_upi,
                total_amount=new_total,
                payment_method=new_pm,
                initial_payment_method=new_init_pm,
                amount_paid=new_amount_paid,
                balance_due=new_balance_due,
                is_fully_paid=new_is_fully_paid,
                status=new_status,
                notes=new_notes,
                is_backdated=order.is_backdated,
                entry_source=order.entry_source,
                entered_by=staff,
                inventory_deducted=order.inventory_deducted,
                register_shift=order.register_shift,
                created_at=timezone.now(),
                is_edited_bill=True,
                edited_from=order,
                edited_from_invoice=order.invoice_number,
                is_superseded=False,
            )

            # Create line items for new_order
            for pl in prepared_lines:
                SaleOrderItem.objects.create(sale_order=new_order, **pl)

            # Apply Inventory StockMovement deltas comparing new_item_qty_map vs old_item_qty_map
            track_stock = (not order.is_backdated) or order.inventory_deducted
            if track_stock and affected_items:
                for item_pk in affected_items:
                    old_q = old_item_qty_map.get(item_pk, 0)
                    new_q = new_item_qty_map.get(item_pk, 0)
                    diff_sold = new_q - old_q
                    if diff_sold != 0:
                        item_obj = Item.objects.select_for_update().filter(pk=item_pk).first()
                        if item_obj:
                            StockMovement.objects.create(
                                item=item_obj,
                                change=-diff_sold,
                                reason=StockMovement.REASON_AUDIT_CORRECTION,
                                note=f"Admin Bill Edit {order.invoice_number} -> {new_inv}: qty adjusted from {old_q} to {new_q} ({reason[:70]})",
                                performed_by=staff
                            )
                            total_stock = StockMovement.objects.filter(item=item_obj).aggregate(total=Sum('change'))['total'] or 0
                            item_obj.quantity = max(0, total_stock)
                            item_obj.save(update_fields=['quantity', 'updated_at'])

            # Create payment transactions for new_order
            if new_pm == SaleOrder.PAYMENT_SPLIT:
                if new_split_cash > Decimal('0.00'):
                    OrderPaymentTransaction.objects.create(
                        order=new_order, store=new_order.store, amount=new_split_cash,
                        payment_method='cash', collected_by=order.cashier or staff,
                        collected_by_name=order.cashier_name or staff.name,
                        notes=f"Initial Split Payment (Cash) [Edited from {order.invoice_number}] #{new_inv}"
                    )
                if new_split_upi > Decimal('0.00'):
                    OrderPaymentTransaction.objects.create(
                        order=new_order, store=new_order.store, amount=new_split_upi,
                        payment_method='upi', collected_by=order.cashier or staff,
                        collected_by_name=order.cashier_name or staff.name,
                        notes=f"Initial Split Payment (UPI) [Edited from {order.invoice_number}] #{new_inv}"
                    )
            elif initial_paid > Decimal('0.00'):
                tx_pm = new_init_pm if new_pm == SaleOrder.PAYMENT_PARTIAL else (
                    new_pm if new_pm in ('cash', 'upi', 'card') else 'other'
                )
                OrderPaymentTransaction.objects.create(
                    order=new_order, store=new_order.store, amount=initial_paid,
                    payment_method=tx_pm, collected_by=order.cashier or staff,
                    collected_by_name=order.cashier_name or staff.name,
                    notes=f"Initial Payment [Edited from {order.invoice_number}] #{new_inv}" + (f" (Due: ₹{new_balance_due})" if new_balance_due > 0 else "")
                )

            # Clone subsequent due settlement payments onto new_order so settlement history transfers cleanly
            for sub_tx in subsequent_payments:
                OrderPaymentTransaction.objects.create(
                    order=new_order, store=sub_tx.store, amount=sub_tx.amount,
                    payment_method=sub_tx.payment_method, collected_by=sub_tx.collected_by,
                    collected_by_name=sub_tx.collected_by_name,
                    transaction_reference=sub_tx.transaction_reference,
                    notes=sub_tx.notes
                )

            # Sync Customer & VIP Card stats
            if target_phone != old_phone and target_phone:
                if old_customer:
                    old_customer.total_spent = max(Decimal('0.00'), (old_customer.total_spent or Decimal('0.00')) - old_total).quantize(Decimal('0.01'))
                    old_customer.total_purchases_count = max(0, (old_customer.total_purchases_count or 1) - 1)
                    old_customer.save(update_fields=['total_spent', 'total_purchases_count', 'updated_at'])

                new_cust, _ = Customer.objects.select_for_update().get_or_create(
                    phone=target_phone,
                    defaults={'name': target_name, 'store': order.store}
                )
                if target_name:
                    new_cust.name = target_name
                new_cust.total_purchases_count = (new_cust.total_purchases_count or 0) + 1
                new_cust.total_spent = ((new_cust.total_spent or Decimal('0.00')) + new_total).quantize(Decimal('0.01'))
                if not new_cust.store_id:
                    new_cust.store = order.store
                new_cust.save()
                new_order.customer = new_cust
                new_order.customer_name = target_name or new_cust.name
                new_order.save(update_fields=['customer', 'customer_name'])
            elif old_customer:
                if target_name and target_name != old_customer.name:
                    old_customer.name = target_name
                delta_spent = new_total - old_total
                old_customer.total_spent = max(Decimal('0.00'), (old_customer.total_spent or Decimal('0.00')) + delta_spent).quantize(Decimal('0.01'))
                vip_delta = new_vip_amt - old_vip_amt
                if vip_delta != Decimal('0.00'):
                    if vip_delta > Decimal('0.00') and (old_customer.vip_card_balance or Decimal('0.00')) < vip_delta:
                        return Response(
                            {'error': f'Insufficient VIP Card balance (₹{old_customer.vip_card_balance}) to cover additional ₹{vip_delta}.'},
                            status=status.HTTP_400_BAD_REQUEST
                        )
                    old_customer.vip_card_balance = ((old_customer.vip_card_balance or Decimal('0.00')) - vip_delta).quantize(Decimal('0.01'))
                    VIPCardTransaction.objects.create(
                        customer=old_customer,
                        store=order.store,
                        card_uid=order.vip_card_uid or old_customer.vip_card_uid,
                        transaction_type=VIPCardTransaction.TYPE_REFUND if vip_delta < 0 else VIPCardTransaction.TYPE_DEBIT,
                        amount=abs(vip_delta),
                        balance_after=old_customer.vip_card_balance,
                        notes=f"Admin Bill Edit {order.invoice_number} -> {new_inv}: {reason[:70]}"
                    )
                old_customer.save()

            # Mark original bill ONLY as superseded while keeping ALL original data & visual appearance intact!
            order.is_superseded = True
            order.superseded_by = new_order
            order.save(update_fields=['is_superseded', 'superseded_by', 'updated_at'])

            # Recompute Closed Register Shift if applicable
            linked_shift = None
            if order.register_shift_id:
                linked_shift = DailyRegisterShift.objects.select_for_update().filter(pk=order.register_shift_id).first()
            if not linked_shift and not order.is_backdated:
                shift_qs = DailyRegisterShift.objects.select_for_update().filter(
                    store=order.store,
                    opened_at__lte=order.created_at
                ).filter(Q(closed_at__gte=order.created_at) | Q(status=DailyRegisterShift.STATUS_OPEN))
                if order.cashier_id:
                    linked_shift = shift_qs.filter(cashier_id=order.cashier_id).order_by('-opened_at').first()
                if not linked_shift:
                    linked_shift = shift_qs.order_by('-opened_at').first()

            if linked_shift and linked_shift.status == DailyRegisterShift.STATUS_CLOSED and linked_shift.closed_at:
                eff_open = min(linked_shift.opened_at, linked_shift.closed_at)
                shift_sales = SaleOrder.objects.filter(
                    Q(store=linked_shift.store, is_superseded=False) &
                    (
                        Q(register_shift=linked_shift) |
                        Q(register_shift__isnull=True, created_at__gte=eff_open, created_at__lte=linked_shift.closed_at)
                    ) &
                    ~Q(status='cancelled') & ~Q(invoice_number__startswith='RET-') & Q(is_backdated=False)
                )
                if linked_shift.cashier_id:
                    shift_sales = shift_sales.filter(cashier_id=linked_shift.cashier_id)

                s_cash_pure = shift_sales.filter(payment_method__iexact='cash').aggregate(t=Sum('amount_paid'))['t'] or Decimal('0.00')
                s_cash_split = shift_sales.filter(payment_method__iexact='split').aggregate(t=Sum('split_cash_amount'))['t'] or Decimal('0.00')
                s_cash_partial = shift_sales.filter(payment_method__iexact='partial', initial_payment_method__iexact='cash').aggregate(t=Sum('amount_paid'))['t'] or Decimal('0.00')
                s_settle_qs = OrderPaymentTransaction.objects.filter(
                    store=linked_shift.store, order__is_superseded=False, payment_method='cash',
                    created_at__gte=eff_open, created_at__lte=linked_shift.closed_at
                ).exclude(notes__startswith='Initial')
                if linked_shift.cashier_id:
                    s_settle_qs = s_settle_qs.filter(collected_by_id=linked_shift.cashier_id)
                s_settle = s_settle_qs.aggregate(t=Sum('amount'))['t'] or Decimal('0.00')

                recalc_cash_sales = s_cash_pure + s_cash_split + s_cash_partial + s_settle
                linked_shift.cash_sales_amount = recalc_cash_sales
                new_expected = (linked_shift.opening_cash + recalc_cash_sales - (linked_shift.cash_payouts_amount or Decimal('0.00'))).quantize(Decimal('0.01'))
                linked_shift.expected_cash = new_expected
                if linked_shift.closing_cash_counted is not None:
                    linked_shift.cash_difference = (linked_shift.closing_cash_counted - new_expected).quantize(Decimal('0.01'))
                audit_line = f"[Admin Bill Edit {order.invoice_number} -> {new_inv} by {staff.name}: {reason[:60]}]"
                linked_shift.closing_notes = f"{linked_shift.closing_notes}\n{audit_line}".strip() if linked_shift.closing_notes else audit_line
                linked_shift.save(update_fields=['cash_sales_amount', 'expected_cash', 'cash_difference', 'closing_notes', 'updated_at'])

            # Immutable Audit Log Entry linked to new_order
            new_snapshot = _snapshot(new_order)
            changes_summary = {}
            for key in ('customer_phone', 'customer_name', 'payment_method', 'total_amount', 'discount_amount', 'tax_amount', 'amount_paid', 'balance_due'):
                if str(prev_snapshot.get(key)) != str(new_snapshot.get(key)):
                    changes_summary[key] = {'from': prev_snapshot.get(key), 'to': new_snapshot.get(key)}
            if items_changed:
                changes_summary['items_modified'] = True

            SaleOrderEditLog.objects.create(
                sale_order=new_order,
                edited_by=staff,
                edited_by_name=staff.name,
                reason=reason,
                changes_summary=changes_summary,
                previous_snapshot=prev_snapshot,
                new_snapshot=new_snapshot,
            )

        updated_new = SaleOrder.objects.prefetch_related('items', 'items__item', 'payments', 'edit_logs').select_related('store', 'customer', 'cashier', 'superseded_by').get(pk=new_order.pk)
        return Response(
            SaleOrderSerializer(updated_new, context={'request': request}).data,
            status=status.HTTP_200_OK
        )


    @action(detail=False, methods=['get'], url_path='ledger-summary')
    def ledger_summary(self, request):
        """
        Returns aggregate KPI totals for the current filter set (same params as list endpoint).
        Used by the frontend to fetch KPI cards without loading all paginated rows.
        Returns: order_count, sales_count, returns_count, net_total, gross_sales, gross_returns,
                 total_discount, total_tax, total_units, total_profit, profit_margin, aov,
                 cashier_names (distinct list).
        """
        from django.db.models import Count, Sum, Case, When, F, IntegerField as DjIntField, DecimalField as DjDecField
        qs = self.get_queryset().filter(is_superseded=False)  # exclude historical superseded rows from KPI totals

        return_q = (Q(invoice_number__startswith='RET-') | Q(status='refunded') | ~Q(return_reference='')) & ~Q(is_exchange=True) & ~Q(invoice_number__startswith='EXC-')

        agg = qs.aggregate(
            order_count=Count('id'),
            sales_count=Count('id', filter=~return_q),
            returns_count=Count('id', filter=return_q),
            gross_sales=Sum(
                Case(
                    When(~return_q, then='total_amount'),
                    default=0,
                    output_field=DjDecField()
                )
            ),
            gross_returns=Sum(
                Case(
                    When(return_q, then='total_amount'),
                    default=0,
                    output_field=DjDecField()
                )
            ),
            total_discount=Sum(
                Case(
                    When(~return_q, then='discount_amount'),
                    default=0,
                    output_field=DjDecField()
                )
            ),
            total_tax=Sum(
                Case(
                    When(~return_q, then='tax_amount'),
                    default=0,
                    output_field=DjDecField()
                )
            ),
        )

        gross_sales = float(agg['gross_sales'] or 0)
        gross_returns = float(agg['gross_returns'] or 0)
        net_total = gross_sales - gross_returns
        order_count = agg['order_count'] or 0
        sales_count = agg['sales_count'] or 0

        # Item-level aggregation for units and cost (across orders matching current filter)
        order_ids = qs.values_list('id', flat=True)
        return_order_ids = qs.filter(return_q).values_list('id', flat=True)
        item_agg = SaleOrderItem.objects.filter(sale_order_id__in=order_ids).aggregate(
            total_units=Sum('quantity'),
            total_cost=Sum(
                Case(
                    When(sale_order_id__in=return_order_ids, then=-(F('unit_cost_price') * F('quantity'))),
                    default=F('unit_cost_price') * F('quantity'),
                    output_field=DjDecField()
                )
            ),
        )
        total_units = int(item_agg['total_units'] or 0)
        total_cost = float(item_agg['total_cost'] or 0)
        total_profit = net_total - total_cost
        profit_margin = round((total_profit / net_total * 100), 1) if net_total > 0 else 0.0

        # Distinct cashier names for filter dropdown
        cashier_names = list(
            qs.exclude(cashier_name='').exclude(cashier_name__isnull=True)
            .values_list('cashier_name', flat=True).distinct().order_by('cashier_name')
        )

        # Full-filter cashier & payment breakdown (DB-aggregated across whole timeline / filter set)
        D0 = Decimal('0.00')
        cashier_groups = qs.values('cashier_name').annotate(
            orders_count=Count('id'),
            turnover=Sum(
                Case(
                    When(~return_q, then='total_amount'),
                    When(return_q, then=-F('total_amount')),
                    default=D0,
                    output_field=DjDecField()
                )
            ),
            cash_collected=Sum(
                Case(
                    When(return_q, then=Case(
                        When(payment_method='cash', then=-F('total_amount')),
                        When(payment_method='split', then=-F('split_cash_amount')),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    When(~return_q, then=Case(
                        When(payment_method='cash', then=F('total_amount')),
                        When(payment_method='split', then=F('split_cash_amount')),
                        When(payment_method='partial', then=Case(
                            When(initial_payment_method='cash', then=F('amount_paid')),
                            When(initial_payment_method='', then=F('amount_paid')),
                            default=D0,
                            output_field=DjDecField()
                        )),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    default=D0,
                    output_field=DjDecField()
                )
            ),
            upi_collected=Sum(
                Case(
                    When(return_q, then=Case(
                        When(payment_method__in=['upi', 'qr'], then=-F('total_amount')),
                        When(payment_method='split', then=-F('split_upi_amount')),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    When(~return_q, then=Case(
                        When(payment_method__in=['upi', 'qr'], then=F('total_amount')),
                        When(payment_method='split', then=F('split_upi_amount')),
                        When(payment_method='partial', then=Case(
                            When(initial_payment_method__in=['upi', 'qr'], then=F('amount_paid')),
                            default=D0,
                            output_field=DjDecField()
                        )),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    default=D0,
                    output_field=DjDecField()
                )
            ),
            card_collected=Sum(
                Case(
                    When(return_q, then=Case(
                        When(payment_method__in=['card', 'vip_card'], then=-F('total_amount')),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    When(~return_q, then=Case(
                        When(payment_method__in=['card', 'vip_card'], then=F('total_amount')),
                        When(payment_method='partial', then=Case(
                            When(initial_payment_method__in=['card', 'vip_card'], then=F('amount_paid')),
                            default=D0,
                            output_field=DjDecField()
                        )),
                        default=D0,
                        output_field=DjDecField()
                    )),
                    default=D0,
                    output_field=DjDecField()
                )
            ),
            due_collected=Sum(
                Case(
                    When(~return_q, then=F('balance_due')),
                    When(return_q, then=-F('balance_due')),
                    default=D0,
                    output_field=DjDecField()
                )
            )
        ).order_by('-turnover')

        cashier_costs = {
            row['sale_order__cashier_name']: row
            for row in SaleOrderItem.objects.filter(sale_order__in=qs).values('sale_order__cashier_name').annotate(
                cost=Sum(
                    Case(
                        When(sale_order__in=qs.filter(return_q), then=-(F('unit_cost_price') * F('quantity'))),
                        default=F('unit_cost_price') * F('quantity'),
                        output_field=DjDecField()
                    )
                ),
                units=Sum('quantity')
            )
        }

        cashier_breakdown = []
        pay_totals = {'cash': 0.0, 'upi': 0.0, 'card': 0.0, 'due': 0.0, 'other': 0.0}

        for cg in cashier_groups:
            c_name = cg['cashier_name'] or 'Counter Staff'
            c_turnover = float(cg['turnover'] or 0)
            c_cost = float(cashier_costs.get(cg['cashier_name'], {}).get('cost') or 0)
            c_profit = c_turnover - c_cost
            c_units = int(cashier_costs.get(cg['cashier_name'], {}).get('units') or 0)
            c_cash = float(cg['cash_collected'] or 0)
            c_upi = float(cg['upi_collected'] or 0)
            c_card = float(cg['card_collected'] or 0)
            c_due = float(cg['due_collected'] or 0)

            pay_totals['cash'] += c_cash
            pay_totals['upi'] += c_upi
            pay_totals['card'] += c_card
            pay_totals['due'] += c_due

            cashier_breakdown.append({
                'name': c_name,
                'orders': cg['orders_count'],
                'turnover': round(c_turnover, 2),
                'profit': round(c_profit, 2),
                'units': c_units,
                'methods': {
                    'cash': round(c_cash, 2),
                    'upi': round(c_upi, 2),
                    'card': round(c_card, 2),
                    'due': round(c_due, 2),
                    'other': 0.0,
                }
            })

        payment_method_breakdown = [
            {'id': 'cash', 'label': 'Cash', 'color': '#10B981', 'amount': round(pay_totals['cash'], 2)},
            {'id': 'upi', 'label': 'UPI / QR', 'color': '#38BDF8', 'amount': round(pay_totals['upi'], 2)},
            {'id': 'card', 'label': 'Card / VIP Card', 'color': '#818CF8', 'amount': round(pay_totals['card'], 2)},
            {'id': 'due', 'label': 'Pending Dues (Khata)', 'color': '#EC4899', 'amount': round(pay_totals['due'], 2)},
        ]

        return Response({
            'order_count': order_count,
            'sales_count': sales_count,
            'returns_count': agg['returns_count'] or 0,
            'net_total': round(net_total, 2),
            'gross_sales': round(gross_sales, 2),
            'gross_returns': round(gross_returns, 2),
            'total_discount': round(float(agg['total_discount'] or 0), 2),
            'total_tax': round(float(agg['total_tax'] or 0), 2),
            'total_units': total_units,
            'total_profit': round(total_profit, 2),
            'profit_margin': profit_margin,
            'aov': round(net_total / sales_count, 2) if sales_count > 0 else 0,
            'cashier_names': cashier_names,
            'cashier_breakdown': cashier_breakdown,
            'payment_method_breakdown': payment_method_breakdown,
        }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['get'], url_path='dues-summary')
    def dues_summary(self, request):
        """
        Returns an aggregated summary of outstanding customer dues/khata across store(s).
        """
        from accounting.services import parse_store_filter_ids
        store_param = request.query_params.get('store') or request.query_params.get('store_id')
        store_list = request.query_params.getlist('store') or request.query_params.getlist('stores')
        target_store_ids = parse_store_filter_ids(store_param, store_list)

        qs = SaleOrder.objects.filter(balance_due__gt=Decimal('0.00'), is_fully_paid=False, is_superseded=False).exclude(status='cancelled')
        if target_store_ids is not None:
            qs = qs.filter(store_id__in=target_store_ids)

        total_due_amt = qs.aggregate(total=Sum('balance_due'))['total'] or Decimal('0.00')
        pending_orders_count = qs.count()
        unique_debtors_count = qs.values('customer_phone').distinct().count()

        recent_due_orders = SaleOrderSerializer(qs.order_by('-created_at')[:25], many=True, context={'request': request}).data

        return Response({
            'total_due_amount': float(total_due_amt),
            'pending_orders_count': pending_orders_count,
            'unique_debtors_count': unique_debtors_count,
            'recent_due_orders': recent_due_orders
        }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['get'], url_path='lookup-for-return')
    def lookup_for_return(self, request):
        """
        Fast lookup of an invoice/bill by number to prepare for return processing.
        Returns original bill metadata, cashier, customer, line items with sold prices,
        and available returnable quantities.
        """
        inv_num = request.query_params.get('invoice_number', '').strip()
        if not inv_num:
            return Response({'error': 'Invoice / Bill number is required.'}, status=status.HTTP_400_BAD_REQUEST)

        order = SaleOrder.objects.filter(invoice_number__iexact=inv_num).first()
        if not order:
            return Response({'error': f"Bill #{inv_num} was not found in the system."}, status=status.HTTP_404_NOT_FOUND)

        if order.invoice_number.startswith('RET-'):
            return Response({'error': f"Bill #{inv_num} is a return voucher and cannot be returned."}, status=status.HTTP_400_BAD_REQUEST)

        data = SaleOrderSerializer(order, context={'request': request}).data
        total_returnable = sum(item.get('returnable_quantity', 0) for item in data['items'])
        data['total_returnable_units'] = total_returnable
        data['is_fully_returned'] = (total_returnable <= 0)
        cust_obj = order.customer
        data['customer_has_vip_card'] = bool(cust_obj and cust_obj.vip_card_uid)
        data['customer_vip_card_uid'] = cust_obj.vip_card_uid if cust_obj else ""
        data['customer_vip_card_balance'] = str(cust_obj.vip_card_balance) if cust_obj else "0.00"
        data['original_payment_method'] = order.payment_method

        return Response(data, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='process-return')
    def process_return(self, request):
        """
        Processes an atomic product return against an existing bill:
        - Validates return quantities against original bill's returnable quantities.
        - Restores inventory stock with new StockMovement entries (reason='return') with timestamp=now.
        - Deducts refund from current shift cash drawer if payment method is cash (via CounterPayout).
        - Generates a new Return Order (RET-YYYYMMDD-XXXX, status='refunded').
        - Updates original line items returned_quantity and sets original bill status to 'refunded' if fully returned.
        """
        serializer = ProcessReturnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        val_data = serializer.validated_data

        inv_num = val_data['invoice_number'].strip()
        refund_method = val_data['refund_payment_method']
        return_notes = val_data.get('notes', '').strip()

        # Consolidate return quantities by sale_order_item_id to prevent multi-entry payload bypass
        consolidated_items = {}
        for r_item in val_data['items']:
            lid = r_item['sale_order_item_id']
            consolidated_items[lid] = consolidated_items.get(lid, 0) + r_item['quantity']

        with transaction.atomic():
            # Concurrency row-locking: lock the original sale order
            order = SaleOrder.objects.select_for_update().filter(invoice_number__iexact=inv_num).first()
            if not order:
                return Response({'error': f"Bill #{inv_num} was not found."}, status=status.HTTP_404_NOT_FOUND)

            if order.invoice_number.startswith('RET-'):
                return Response({'error': "Cannot return items from a return voucher."}, status=status.HTTP_400_BAD_REQUEST)

            # Strict validation of refund payment method:
            if refund_method == SaleOrder.PAYMENT_VIP_CARD:
                if not order.customer or not order.customer.vip_card_uid:
                    return Response(
                        {'error': 'Customer does not have a registered VIP Card to receive a credit refund. Please select Cash or UPI.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )
            elif refund_method == SaleOrder.PAYMENT_CARD:
                if order.payment_method != SaleOrder.PAYMENT_CARD:
                    orig_mode = order.get_payment_method_display()
                    return Response(
                        {'error': f'Original bill #{order.invoice_number} was paid via {orig_mode}. Cannot issue a Card refund to a customer who did not pay with card.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

            staff_member = get_current_staff(request)
            store = order.store
            cashier_name = staff_member.name if staff_member else "Cashier"
            cashier_role = staff_member.role.name if staff_member and staff_member.role else "Cashier"

            # 1. Validate all line items with row-level locks
            prepared_returns = []
            total_refund = Decimal('0.00')

            # Calculate total already refunded on this order across previous returns
            prev_return_orders = SaleOrder.objects.filter(return_reference=order.invoice_number, status=SaleOrder.STATUS_REFUNDED)
            total_already_refunded = prev_return_orders.aggregate(t=Sum('total_amount'))['t'] or Decimal('0.00')
            remaining_bill_refundable = max(Decimal('0.00'), (order.total_amount or Decimal('0.00')) - total_already_refunded)

            all_order_items = {it.id: it for it in order.items.select_for_update().all()}
            order_total = order.total_amount or Decimal('0.00')
            items_total = sum((it.total_price for it in all_order_items.values()), Decimal('0.00'))

            for line_id, qty in consolidated_items.items():
                line_obj = all_order_items.get(line_id)
                if not line_obj:
                    return Response(
                        {'error': f"Line item ID #{line_id} does not belong to bill #{order.invoice_number}."},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                avail_qty = max(0, line_obj.quantity - (line_obj.returned_quantity or 0))
                if qty > avail_qty:
                    return Response(
                        {'error': f"Cannot return {qty} units of '{line_obj.item_name}'. Only {avail_qty} unit(s) available to return."},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                # Calculate the exact effective unit price paid on this bill after line and order discounts
                line_total = line_obj.total_price or Decimal('0.00')
                if items_total > Decimal('0.00') and order_total < items_total:
                    line_effective_total = (line_total * (order_total / items_total)).quantize(Decimal('0.01'))
                else:
                    line_effective_total = line_total

                effective_unit_price = (line_effective_total / Decimal(line_obj.quantity)).quantize(Decimal('0.01'))
                prev_line_refunded = (effective_unit_price * Decimal(line_obj.returned_quantity or 0)).quantize(Decimal('0.01'))

                # If returning all remaining units of this line item, take exact remaining effective total to avoid fractional cent rounding
                if qty == avail_qty:
                    refund_for_line = max(Decimal('0.00'), line_effective_total - prev_line_refunded)
                else:
                    refund_for_line = (effective_unit_price * Decimal(qty)).quantize(Decimal('0.01'))

                total_refund += refund_for_line
                prepared_returns.append((line_obj, qty, refund_for_line, effective_unit_price))

            # If this return completes 100% of all returnable units on the entire bill,
            # guarantee that total refund exactly zeroes out the remaining bill balance down to the last paisa
            total_remaining_after_this = sum(
                max(0, it.quantity - (it.returned_quantity or 0) - consolidated_items.get(it.id, 0))
                for it in all_order_items.values()
            )
            if total_remaining_after_this == 0 and prepared_returns and remaining_bill_refundable > Decimal('0.00'):
                diff = remaining_bill_refundable - total_refund
                if abs(diff) <= Decimal('0.05') and diff != Decimal('0.00'):
                    last_item, last_qty, last_refund, last_eff = prepared_returns[-1]
                    adjusted_refund = last_refund + diff
                    prepared_returns[-1] = (last_item, last_qty, adjusted_refund, last_eff)
                    total_refund = remaining_bill_refundable

            if total_refund <= Decimal('0.00'):
                return Response({'error': "Refund total must be greater than zero."}, status=status.HTTP_400_BAD_REQUEST)

            now_dt = timezone.now()

            # 2. Restore Stock with new StockMovement entries and update line item counts
            for line_obj, qty, refund_line, _ in prepared_returns:
                if line_obj.item:
                    StockMovement.objects.create(
                        item=line_obj.item,
                        change=qty,
                        reason=StockMovement.REASON_RETURN,
                        performed_by=staff_member,
                        performed_by_name=cashier_name,
                        performed_by_role=cashier_role,
                        note=f"Return from #{order.invoice_number} ({line_obj.item_name} x{qty}) - Refund ₹{refund_line}"
                    )
                    # Sync Item.quantity directly from ledger
                    total_stock = StockMovement.objects.filter(item=line_obj.item).aggregate(total=Sum('change'))['total'] or 0
                    Item.objects.filter(id=line_obj.item.id).update(quantity=max(0, total_stock))

                # Update returned_quantity on the original line item
                line_obj.returned_quantity = (line_obj.returned_quantity or 0) + qty
                line_obj.save(update_fields=['returned_quantity'])

            # 3. Create Return SaleOrder
            ret_number = generate_next_return_number(store)
            ret_order = SaleOrder.objects.create(
                invoice_number=ret_number,
                return_reference=order.invoice_number,
                store=store,
                cashier=staff_member,
                cashier_name=cashier_name,
                customer=order.customer,
                customer_phone=order.customer_phone,
                customer_name=order.customer_name,
                customer_email=order.customer_email,
                customer_gst_number=order.customer_gst_number or (order.customer.gst_number if order.customer else ""),
                subtotal=total_refund,
                tax_amount=Decimal('0.00'),
                discount_amount=Decimal('0.00'),
                vip_card_uid=order.vip_card_uid if refund_method == SaleOrder.PAYMENT_VIP_CARD else "",
                total_amount=total_refund,
                payment_method=refund_method,
                amount_paid=total_refund,
                change_returned=Decimal('0.00'),
                status=SaleOrder.STATUS_REFUNDED,
                notes=f"Return for Bill #{order.invoice_number}. {return_notes}".strip(),
            )

            # 4. Create SaleOrderItems for the return voucher
            for line_obj, qty, refund_line, eff_unit_price in prepared_returns:
                SaleOrderItem.objects.create(
                    sale_order=ret_order,
                    item=line_obj.item,
                    item_name=line_obj.item_name,
                    item_uid=line_obj.item_uid,
                    unit_cost_price=line_obj.unit_cost_price,
                    unit_selling_price=eff_unit_price,
                    unit_mrp=line_obj.unit_mrp,
                    quantity=qty,
                    returned_quantity=qty,
                    total_price=refund_line,
                )

            # 5. Shift Register Drawer Deduction (if refund is in cash)
            if refund_method == SaleOrder.PAYMENT_CASH:
                payout_num = generate_next_payout_number(store)
                CounterPayout.objects.create(
                    payout_number=payout_num,
                    store=store,
                    amount=total_refund,
                    category=CounterPayout.CATEGORY_REFUND,
                    payment_method=CounterPayout.PAYMENT_CASH,
                    paid_to=order.customer_name or "Customer Return",
                    paid_by=staff_member,
                    paid_by_name=cashier_name,
                    reason=f"Cash Refund for Return #{ret_number} (Bill #{order.invoice_number})",
                    receipt_number=ret_number,
                    paid_at=now_dt,
                )

            # 6. Customer Statistics & VIP Card Balance Update
            if order.customer:
                cust = Customer.objects.select_for_update().filter(id=order.customer.id).first()
                if cust:
                    cust.total_spent = max(Decimal('0.00'), cust.total_spent - total_refund)
                    # Adjust VIP Card balance and log transaction if refund method is vip_card
                    if refund_method == SaleOrder.PAYMENT_VIP_CARD and cust.vip_card_uid:
                        cust.vip_card_balance = (cust.vip_card_balance + total_refund).quantize(Decimal('0.01'))
                        VIPCardTransaction.objects.create(
                            customer=cust,
                            store=store,
                            card_uid=cust.vip_card_uid,
                            transaction_type=VIPCardTransaction.TYPE_REFUND,
                            amount=total_refund,
                            balance_after=cust.vip_card_balance,
                            sale_order=ret_order,
                            notes=f"Refund to VIP card from Return #{ret_number} (Bill #{order.invoice_number})"
                        )

                    # Adjust VIP savings proportionally if original bill had a VIP discount
                    if order.vip_discount_amount > Decimal('0.00') and order_total > Decimal('0.00'):
                        savings_reduction = (order.vip_discount_amount * (total_refund / order_total)).quantize(Decimal('0.01'))
                        cust.total_vip_savings = max(Decimal('0.00'), (cust.total_vip_savings or Decimal('0.00')) - savings_reduction)

                    # If this return exhausts all items on the bill, decrement purchases count
                    if total_remaining_after_this == 0:
                        cust.total_purchases_count = max(0, (cust.total_purchases_count or 1) - 1)

                    cust.save()

            # 7. Update original order status if fully refunded
            if total_remaining_after_this == 0:
                order.status = SaleOrder.STATUS_REFUNDED
            stamp = now_dt.strftime('%Y-%m-%d %H:%M')
            order.notes = (order.notes + f"\n[Returned ₹{total_refund} via #{ret_number} on {stamp}]").strip()
            order.save(update_fields=['status', 'notes', 'updated_at'])

            out_data = SaleOrderSerializer(ret_order, context={'request': request}).data

            return Response({
                'message': f"Return #{ret_number} processed successfully.",
                'return_order': out_data,
                'refund_amount': float(total_refund),
                'refund_payment_method': refund_method,
                'original_invoice_number': order.invoice_number,
            }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='send-whatsapp')
    def send_whatsapp(self, request, pk=None):
        """
        Generates and sends invoice PDF via Meta WhatsApp Cloud API directly to the customer.
        Supports uploading the exact visual rendered receipt PDF from the frontend.
        """
        order = self.get_object()
        phone_override = request.data.get('phone')
        force_resend = str(request.data.get('force', request.data.get('force_resend', ''))).lower() in ('1', 'true', 'yes')

        uploaded_pdf_file = request.FILES.get('pdf_file')
        pdf_bytes = uploaded_pdf_file.read() if uploaded_pdf_file else None

        from inventory.whatsapp_service import send_whatsapp_bill_for_order
        success, res_data, error_msg = send_whatsapp_bill_for_order(
            order,
            recipient_phone=phone_override,
            pdf_bytes=pdf_bytes,
            force_resend=force_resend
        )

        if success:
            is_exchange = bool(
                getattr(order, 'is_exchange', False) or
                (order.invoice_number and str(order.invoice_number).startswith('EXC-'))
            )
            is_return = bool(
                not is_exchange and (
                    getattr(order, 'is_return', False) or
                    (order.invoice_number and str(order.invoice_number).startswith('RET-')) or
                    getattr(order, 'return_reference', None) or
                    getattr(order, 'status', '') == 'refunded'
                )
            )
            item_type = "Exchange bill" if is_exchange else ("Return voucher" if is_return else "Bill")
            return Response({
                'success': True,
                'message': f"{item_type} #{order.invoice_number} sent successfully via WhatsApp Cloud API.",
                'data': res_data
            }, status=status.HTTP_200_OK)
        else:
            return Response({
                'success': False,
                'error': error_msg or 'Failed to send WhatsApp message.',
                'data': res_data
            }, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['post'], url_path='parse-historical-sheet')
    def parse_historical_sheet(self, request):
        """
        AI Multimodal OCR Endpoint for Multi-Bill Historical Tally Sheets:
        - Accepts uploaded sheet photo(s) and operator custom prompt.
        - Parses all distinct customer bills on the sheet.
        - Enforces Strict Catalog Verification: Checks all line items against store Item inventory.
        - Returns separate valid_bills and rejected_bills queues with highlighted anomaly details.
        """
        from inventory.ai_service import extract_historical_sheet_bills

        files = request.FILES.getlist('files') or request.FILES.getlist('images')
        single_file = request.FILES.get('file') or request.FILES.get('image')
        if single_file and single_file not in files:
            files.append(single_file)

        if not files:
            return Response(
                {'error': 'No files provided. Please upload at least one tally sheet image, document, or CSV file.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        store_id = request.data.get('store') or request.data.get('store_id')
        staff_member = get_current_staff(request)
        if not store_id and staff_member and staff_member.store:
            store_id = staff_member.store.id

        custom_prompt = request.data.get('custom_prompt', '') or request.data.get('context', '')
        if not isinstance(custom_prompt, str):
            custom_prompt = ''

        # Parse optional custom API keys passed by the client
        api_keys = []
        raw_keys = request.data.get('api_keys')
        if raw_keys:
            if isinstance(raw_keys, list):
                api_keys = raw_keys
            elif isinstance(raw_keys, str):
                try:
                    parsed_keys = json.loads(raw_keys)
                    if isinstance(parsed_keys, list):
                        api_keys = parsed_keys
                    else:
                        api_keys = [raw_keys]
                except Exception:
                    api_keys = [k.strip() for k in raw_keys.split(',') if k.strip()]

        files_data = []
        for f in files:
            files_data.append({
                'name': f.name,
                'bytes': f.read(),
                'mime_type': getattr(f, 'content_type', 'image/jpeg') or 'image/jpeg'
            })

        try:
            result = extract_historical_sheet_bills(
                files_data=files_data,
                custom_prompt=custom_prompt,
                store_id=int(store_id) if store_id else None,
                custom_api_keys=api_keys
            )
            return Response(result, status=status.HTTP_200_OK)
        except ValueError as v_err:
            return Response({'error': str(v_err)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as err:
            logger.error(f"Historical sheet extraction error: {err}")
            return Response({'error': f"AI Sheet extraction failed: {str(err)}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    @action(detail=False, methods=['post'], url_path='commit-historical-batch')
    def commit_historical_batch(self, request):
        """
        Atomic Commit Endpoint for Verified Historical Bills:
        - Validates that every line item has a valid item_id existing in the catalog.
        - Blocks and rejects any batch containing uncataloged items (production integrity gate).
        - Saves SaleOrders with created_at = manual_batch_datetime and is_backdated = True.
        - Isolates from today's active register shift cash drawer.
        - Supports optional stock deduction toggle (default: False).
        """
        from django.db import transaction
        from django.utils.dateparse import parse_datetime
        from inventory.models import GlobalSequence, Store, Item, Customer, SaleOrder, SaleOrderItem, StockMovement
        from inventory.services import adjust_stock
        import re

        store_id = request.data.get('store_id') or request.data.get('store')
        staff_member = get_current_staff(request)
        if not store_id and staff_member and staff_member.store:
            store_id = staff_member.store.id

        if not store_id:
            return Response({'error': 'Store branch ID is required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            store = Store.objects.get(id=store_id)
        except Store.DoesNotExist:
            return Response({'error': 'Specified store branch does not exist.'}, status=status.HTTP_404_NOT_FOUND)

        raw_batch_dt = request.data.get('batch_datetime')
        if not raw_batch_dt:
            return Response({'error': 'Manual batch datetime is required for historical inward.'}, status=status.HTTP_400_BAD_REQUEST)

        parsed_dt = parse_datetime(raw_batch_dt)
        if not parsed_dt:
            try:
                from datetime import datetime
                parsed_dt = datetime.fromisoformat(raw_batch_dt.replace('Z', '+00:00'))
            except Exception:
                return Response({'error': f"Invalid batch datetime format: '{raw_batch_dt}'. Use ISO format (YYYY-MM-DDTHH:mm:ss)."}, status=status.HTTP_400_BAD_REQUEST)

        if parsed_dt and timezone.is_naive(parsed_dt):
            parsed_dt = timezone.make_aware(parsed_dt)

        # Deduct stock option from request (default True: backward entries must deduct stock and verify non-negativity)
        raw_deduct = request.data.get('deduct_inventory_stock')
        if raw_deduct is not None:
            deduct_stock = str(raw_deduct).lower() in ('true', '1', 'yes')
        else:
            deduct_stock = True

        entry_source = request.data.get('entry_source', 'sheet_photo_ocr')
        sheet_ref = request.data.get('sheet_reference', '')
        bills_data = request.data.get('bills', [])

        if not bills_data or not isinstance(bills_data, list):
            return Response({'error': 'No bills provided in batch.'}, status=status.HTTP_400_BAD_REQUEST)

        # STRICT VALIDATION GATE: Check that all items in all submitted bills exist in DB!
        catalog_item_ids = set(Item.objects.filter(Q(store=store) | Q(store__isnull=True)).values_list('id', flat=True))

        # If stock deduction is requested, aggregate total units needed per item to ensure no item goes negative
        batch_required_quantities = {}

        for idx, b in enumerate(bills_data):
            b_num = b.get('bill_index') or (idx + 1)
            b_items = b.get('items', [])
            if not b_items:
                return Response(
                    {'error': f"Bill #{b_num} has no line items. Cannot commit empty bill."},
                    status=status.HTTP_400_BAD_REQUEST
                )
            for it in b_items:
                i_id = it.get('item_id')
                if not i_id or i_id not in catalog_item_ids:
                    return Response(
                        {
                            'error': f"Production Gate Rejection: Bill #{b_num} contains unverified item '{it.get('raw_code') or it.get('item_name')}'. All items must be resolved against catalog before pushing.",
                            'rejected_bill_index': b_num
                        },
                        status=status.HTTP_400_BAD_REQUEST
                    )
                if deduct_stock:
                    qty = int(it.get('quantity', 1))
                    batch_required_quantities[i_id] = batch_required_quantities.get(i_id, 0) + qty

        if deduct_stock and batch_required_quantities:
            items_to_check = {it.id: it for it in Item.objects.filter(id__in=batch_required_quantities.keys())}
            insufficient_items = []
            for i_id, needed_qty in batch_required_quantities.items():
                checked_item = items_to_check.get(i_id)
                avail_qty = int(checked_item.quantity) if checked_item else 0
                if avail_qty < needed_qty:
                    insufficient_items.append({
                        'item_id': checked_item.id if checked_item else i_id,
                        'item_uid': checked_item.uid if checked_item else str(i_id),
                        'item_name': checked_item.name if checked_item else f"Item #{i_id}",
                        'available_stock': max(0, avail_qty),
                        'required_stock': needed_qty,
                        'shortfall': needed_qty - max(0, avail_qty)
                    })

            if insufficient_items:
                first_deficit = insufficient_items[0]
                summary_names = ", ".join([f"'{d['item_name']}' (UID: {d['item_uid']}, Needed: {d['required_stock']}, Available: {d['available_stock']})" for d in insufficient_items[:3]])
                if len(insufficient_items) > 3:
                    summary_names += f" and {len(insufficient_items) - 3} more item(s)"

                return Response(
                    {
                        'error': (
                            f"Historical batch rejected: Stock deduction would cause negative inventory. "
                            f"Stock must always remain 0 or a positive integer. "
                            f"Deficit found in: {summary_names}. "
                            f"Please restock these items in inventory and click 'Revalidate Stock', or commit without stock deduction."
                        ),
                        'insufficient_stock_items': insufficient_items,
                        'item_id': first_deficit['item_id'],
                        'available_stock': first_deficit['available_stock'],
                        'required_stock': first_deficit['required_stock']
                    },
                    status=status.HTTP_400_BAD_REQUEST
                )

        # ATOMIC INWARD COMMIT
        cashier_name = staff_member.name if staff_member else "Manager (Historical)"
        created_orders = []
        total_revenue = Decimal('0.00')

        with transaction.atomic():
            date_prefix = parsed_dt.strftime('%Y%m%d')
            seq_name = f"hist_order_{store.id}_{date_prefix}"

            for idx, b in enumerate(bills_data):
                b_num = b.get('bill_index') or (idx + 1)
                cust_phone = re.sub(r'\D', '', str(b.get('customer_phone') or '').strip())
                if len(cust_phone) != 10:
                    cust_phone = "0000000000"

                cust_name = b.get('customer_name') or (f"Customer ({cust_phone})" if cust_phone != "0000000000" else "Walk-in Customer")
                customer, _ = Customer.objects.get_or_create(phone=cust_phone, defaults={'name': cust_name, 'store': store})

                next_val = GlobalSequence.get_next_val(seq_name)
                inv_num = f"INV-{date_prefix}-HIST{next_val:03d}"

                b_items = b.get('items', [])
                gross_subtotal = Decimal('0.00')
                for it in b_items:
                    unit_p = Decimal(str(it.get('unit_price', '0.00'))).quantize(Decimal('0.01'))
                    qty = int(it.get('quantity', 1))
                    gross_subtotal += (unit_p * qty).quantize(Decimal('0.01'))

                pay_method = str(b.get('payment_method') or 'cash').strip().lower()
                if pay_method not in ['cash', 'upi', 'card', 'split']:
                    pay_method = 'cash'

                total_revenue += gross_subtotal

                order = SaleOrder.objects.create(
                    invoice_number=inv_num,
                    store=store,
                    cashier=staff_member,
                    cashier_name=cashier_name,
                    customer=customer,
                    customer_phone=cust_phone,
                    customer_name=cust_name,
                    subtotal=gross_subtotal,
                    tax_amount=Decimal('0.00'),
                    discount_amount=Decimal('0.00'),
                    total_amount=gross_subtotal,
                    payment_method=pay_method,
                    amount_paid=gross_subtotal,
                    balance_due=Decimal('0.00'),
                    is_fully_paid=True,
                    status=SaleOrder.STATUS_COMPLETED,
                    notes=f"Historical Past Bill (Batch: {date_prefix}, Sheet Ref: {sheet_ref or 'Clipboard Slip'})",
                    is_backdated=True,
                    entry_source=entry_source,
                    entered_at=timezone.now(),
                    entered_by=staff_member,
                    original_bill_reference=f"Bill #{b_num}",
                    inventory_deducted=deduct_stock,
                    created_at=parsed_dt
                )

                for it in b_items:
                    item_obj = Item.objects.select_for_update().get(id=it['item_id'])
                    qty = int(it.get('quantity', 1))
                    unit_p = Decimal(str(it.get('unit_price', item_obj.selling_price))).quantize(Decimal('0.01'))
                    line_tot = (unit_p * qty).quantize(Decimal('0.01'))

                    SaleOrderItem.objects.create(
                        sale_order=order,
                        item=item_obj,
                        item_name=item_obj.name,
                        item_uid=item_obj.uid,
                        unit_cost_price=item_obj.cost_price,
                        unit_selling_price=unit_p,
                        unit_mrp=item_obj.effective_mrp,
                        quantity=qty,
                        total_price=line_tot
                    )

                    if deduct_stock:
                        adjust_stock(
                            item=item_obj,
                            change=-qty,
                            reason=StockMovement.REASON_SALE,
                            note=f"Historical Sale #{inv_num} ({parsed_dt.strftime('%d-%m-%Y')})",
                            performed_by=staff_member
                        )

                created_orders.append({
                    'id': order.id,
                    'invoice_number': order.invoice_number,
                    'customer_phone': order.customer_phone,
                    'total_amount': float(order.total_amount),
                    'payment_method': order.payment_method,
                    'items_count': len(b_items)
                })

        return Response({
            'success': True,
            'message': f"Successfully committed {len(created_orders)} historical bills for date {parsed_dt.strftime('%d-%m-%Y')}.",
            'total_bills_committed': len(created_orders),
            'total_revenue_recorded': float(total_revenue),
            'batch_datetime': parsed_dt.isoformat(),
            'created_orders': created_orders
        }, status=status.HTTP_201_CREATED)





class CounterPayoutViewSet(viewsets.ModelViewSet):
    """
    On-counter Cash / Expense Payout ViewSet.
    Records and audits cash or digital payments made directly from the store register
    for incoming stock deliveries, logistics/freight, utilities, repairs, or staff expenses.
    """
    queryset = CounterPayout.objects.select_related('store', 'paid_by').all()
    serializer_class = CounterPayoutSerializer
    pagination_class = OptionalPageNumberPagination

    def get_queryset(self):
        qs = super().get_queryset()
        store_id = self.request.query_params.get('store') or self.request.query_params.get('store_id')
        if store_id and str(store_id).strip().lower() != 'all':
            s_ids = [s.strip() for s in str(store_id).split(',') if s.strip().isdigit()]
            if len(s_ids) == 1:
                qs = qs.filter(store_id=s_ids[0])
            elif len(s_ids) > 1:
                qs = qs.filter(store_id__in=s_ids)

        category = self.request.query_params.get('category')
        if category and category != 'all':
            qs = qs.filter(category=category)

        payment_method = self.request.query_params.get('payment_method')
        if payment_method and payment_method != 'all':
            qs = qs.filter(payment_method=payment_method)

        search = self.request.query_params.get('search', '').strip()
        if search:
            qs = qs.filter(
                Q(payout_number__icontains=search) |
                Q(paid_to__icontains=search) |
                Q(paid_by_name__icontains=search) |
                Q(reason__icontains=search) |
                Q(receipt_number__icontains=search)
            )

        start_time_raw = self.request.query_params.get('start_time') or self.request.query_params.get('start_date')
        end_time_raw = self.request.query_params.get('end_time') or self.request.query_params.get('end_date')
        if start_time_raw:
            start_time = parse_filter_datetime(start_time_raw)
            if start_time:
                qs = qs.filter(paid_at__gte=start_time)
        if end_time_raw:
            end_time = parse_filter_datetime(end_time_raw)
            if end_time:
                # If date only, make end of day inclusive
                if len(str(end_time_raw).strip()) == 10:
                    end_time = end_time.replace(hour=23, minute=59, second=59, microsecond=999999)
                qs = qs.filter(paid_at__lte=end_time)

        ordering = self.request.query_params.get('ordering')
        order_field_map = {
            'paid_at': 'paid_at',
            '-paid_at': '-paid_at',
            'amount': 'amount',
            '-amount': '-amount',
            'created_at': 'created_at',
            '-created_at': '-created_at',
        }
        order_by_field = order_field_map.get(ordering, '-paid_at')
        return qs.order_by(order_by_field, '-created_at')

    @action(detail=False, methods=['get'], url_path='payout-summary')
    def payout_summary(self, request):
        """
        Database-level aggregation of counter payouts for summary cards and breakdown charts.
        """
        qs = self.get_queryset()
        from django.db.models import Sum, Count, Case, When, F
        stats = qs.aggregate(
            total_count=Count('id'),
            total_disbursed=Sum('amount'),
            cash_total=Sum(Case(When(payment_method__iexact='cash', then=F('amount')), default=Decimal('0.00'))),
            digital_total=Sum(Case(When(~Q(payment_method__iexact='cash'), then=F('amount')), default=Decimal('0.00'))),
        )
        cat_breakdown = list(qs.values('category').annotate(cat_total=Sum('amount')).order_by('-cat_total'))
        top_cat = cat_breakdown[0]['category'] if cat_breakdown else None
        top_cat_amt = float(cat_breakdown[0]['cat_total']) if cat_breakdown else 0.0

        return Response({
            'total_count': stats['total_count'] or 0,
            'total_disbursed': float(stats['total_disbursed'] or 0),
            'cash_total': float(stats['cash_total'] or 0),
            'digital_total': float(stats['digital_total'] or 0),
            'category_breakdown': cat_breakdown,
            'top_category': top_cat,
            'top_category_amount': top_cat_amt,
        }, status=status.HTTP_200_OK)

    def perform_create(self, serializer):
        request = self.request
        staff_member = getattr(request, 'staff_member', None)
        paid_by_name = serializer.validated_data.get('paid_by_name')
        if not paid_by_name:
            paid_by_name = (
                staff_member.name
                if staff_member
                else (request.user.get_full_name() or request.user.username or "Cashier")
            )

        store = serializer.validated_data.get('store')
        if not store:
            if staff_member and staff_member.store:
                store = staff_member.store
            else:
                from .models import Store
                store_param = request.data.get('store_id') or request.query_params.get('store')
                if store_param:
                    store = Store.objects.filter(id=store_param).first()
                if not store:
                    store = Store.objects.first()

        serializer.save(
            paid_by=staff_member,
            paid_by_name=paid_by_name,
            store=store
        )


class DailyRegisterShiftViewSet(viewsets.ModelViewSet):
    """
    Cash Register Drawer Shift Management ViewSet.
    Handles Day-Start opening cash float entry and Day-End closing cash reconciliation.
    Strictly isolates shifts by authenticated cashier ID so users only manage their own register shifts.
    """
    queryset = DailyRegisterShift.objects.select_related('store', 'cashier', 'closed_by').all()
    serializer_class = DailyRegisterShiftSerializer
    pagination_class = OptionalPageNumberPagination

    def get_staff_from_request(self, request):
        staff = getattr(request, 'staff_member', None)
        if not staff:
            staff = get_current_staff(request)
        return staff

    def get_queryset(self):
        qs = super().get_queryset()
        store_id = self.request.query_params.get('store') or self.request.query_params.get('store_id')
        if store_id:
            qs = qs.filter(store_id=store_id)

        cashier_param = self.request.query_params.get('cashier') or self.request.query_params.get('cashier_id')
        if cashier_param:
            qs = qs.filter(Q(cashier_id=cashier_param) | Q(cashier__staff_id__iexact=str(cashier_param)) | Q(cashier_name__iexact=str(cashier_param)))

        status_param = self.request.query_params.get('status')
        if status_param:
            qs = qs.filter(status=status_param)

        date_param = self.request.query_params.get('date')
        if date_param:
            qs = qs.filter(Q(closed_at__date=date_param) | Q(closed_at__isnull=True, opened_at__date=date_param))

        start_date = self.request.query_params.get('start_date')
        end_date = self.request.query_params.get('end_date')
        if start_date:
            qs = qs.filter(Q(closed_at__date__gte=start_date) | Q(closed_at__isnull=True, opened_at__date__gte=start_date))
        if end_date:
            qs = qs.filter(Q(closed_at__date__lte=end_date) | Q(closed_at__isnull=True, opened_at__date__lte=end_date))

        start_time = parse_filter_datetime(self.request.query_params.get('start_time'))
        end_time = parse_filter_datetime(self.request.query_params.get('end_time'))
        if start_time:
            qs = qs.filter(Q(closed_at__gte=start_time) | Q(closed_at__isnull=True, opened_at__gte=start_time))
        if end_time:
            qs = qs.filter(Q(closed_at__lte=end_time) | Q(closed_at__isnull=True, opened_at__lte=end_time))

        has_discrepancy = self.request.query_params.get('has_discrepancy')
        if has_discrepancy in ['true', 'True', '1']:
            qs = qs.filter(status=DailyRegisterShift.STATUS_CLOSED).exclude(cash_difference=Decimal('0.00'))

        is_settled = self.request.query_params.get('is_discrepancy_settled')
        if is_settled in ['true', 'True', '1']:
            qs = qs.filter(is_discrepancy_settled=True)
        elif is_settled in ['false', 'False', '0']:
            qs = qs.filter(is_discrepancy_settled=False)

        return qs.order_by('-opened_at', '-id')

    @action(detail=False, methods=['get'], url_path='current-shift')
    def current_shift(self, request):
        """
        Fetches the current active/open register shift specifically for the authenticated cashier,
        along with live cash sales and payout calculations since opening.
        """
        store_id = request.query_params.get('store') or request.query_params.get('store_id')
        staff_member = self.get_staff_from_request(request)
        if not store_id and staff_member and staff_member.store:
            store_id = staff_member.store.id

        if not store_id:
            store_obj = Store.objects.first()
            store_id = store_obj.id if store_obj else None

        if not store_id:
            return Response({'error': 'No active store found.'}, status=status.HTTP_400_BAD_REQUEST)

        cashier_param = request.query_params.get('cashier') or request.query_params.get('cashier_id') or request.query_params.get('staff_id')
        shift_id_param = request.query_params.get('shift_id') or request.query_params.get('register_shift')

        open_shift = None

        # 1. If a specific shift ID is explicitly queried
        if shift_id_param:
            open_shift = DailyRegisterShift.objects.filter(
                store_id=store_id,
                pk=shift_id_param,
                status=DailyRegisterShift.STATUS_OPEN
            ).first()

        # 2. If a specific cashier is explicitly queried
        elif cashier_param:
            open_shift = DailyRegisterShift.objects.filter(
                store_id=store_id,
                cashier_id=cashier_param,
                status=DailyRegisterShift.STATUS_OPEN
            ).order_by('-opened_at').first()
            if not open_shift:
                open_shift = DailyRegisterShift.objects.filter(
                    Q(store_id=store_id, status=DailyRegisterShift.STATUS_OPEN) &
                    (Q(cashier__staff_id__iexact=str(cashier_param)) | Q(cashier_name__iexact=str(cashier_param)))
                ).order_by('-opened_at').first()

        # 3. If caller is an authenticated staff member, find shift opened for THEIR ID
        elif staff_member:
            open_shift = DailyRegisterShift.objects.filter(
                store_id=store_id,
                cashier=staff_member,
                status=DailyRegisterShift.STATUS_OPEN
            ).order_by('-opened_at').first()

            # Backward compatibility: Check if a legacy shift was opened under this staff member's name
            if not open_shift:
                legacy_shift = DailyRegisterShift.objects.filter(
                    store_id=store_id,
                    cashier__isnull=True,
                    status=DailyRegisterShift.STATUS_OPEN
                ).filter(
                    Q(cashier_name__iexact=staff_member.name) | Q(cashier_name__iexact=staff_member.staff_id)
                ).order_by('-opened_at').first()
                if legacy_shift:
                    legacy_shift.cashier = staff_member
                    legacy_shift.save(update_fields=['cashier'])
                    open_shift = legacy_shift

            # Backward compatibility for Owner/Admin if they haven't opened a shift but want store overview
            if not open_shift and (getattr(staff_member, 'is_owner', False) or (staff_member.role and staff_member.role.is_owner)):
                if request.query_params.get('all_cashiers') in ['true', '1', 'True']:
                    open_shift = DailyRegisterShift.objects.filter(
                        store_id=store_id,
                        status=DailyRegisterShift.STATUS_OPEN
                    ).order_by('-opened_at').first()

        # 4. Fallback for unauthenticated test runner / legacy calls
        else:
            open_shift = DailyRegisterShift.objects.filter(
                store_id=store_id,
                status=DailyRegisterShift.STATUS_OPEN
            ).order_by('-opened_at').first()

        if not open_shift:
            # Check most recent closed shift for this cashier (or store)
            last_closed_qs = DailyRegisterShift.objects.filter(
                store_id=store_id,
                status=DailyRegisterShift.STATUS_CLOSED
            )
            if staff_member:
                last_closed = last_closed_qs.filter(cashier=staff_member).order_by('-closed_at').first()
                if not last_closed:
                    last_closed = last_closed_qs.order_by('-closed_at').first()
            else:
                last_closed = last_closed_qs.order_by('-closed_at').first()

            return Response({
                'has_open_shift': False,
                'shift': None,
                'active_shift': None,
                'last_closed_shift': DailyRegisterShiftSerializer(last_closed).data if last_closed else None
            }, status=status.HTTP_200_OK)

        # Compute live cash flow since shift opened (strictly isolated to this cashier's sales)
        effective_opened_at = open_shift.opened_at
        if effective_opened_at > timezone.now():
            effective_opened_at = timezone.now()

        shift_cash_sales_qs = SaleOrder.objects.filter(
            Q(store_id=store_id, created_at__gte=effective_opened_at) &
            ~Q(status='cancelled') &
            ~Q(invoice_number__startswith='RET-') &
            Q(is_backdated=False)
        )
        if open_shift.cashier_id:
            shift_cash_sales_qs = shift_cash_sales_qs.filter(cashier_id=open_shift.cashier_id)

        cash_sales_pure = shift_cash_sales_qs.filter(
            payment_method__iexact='cash'
        ).aggregate(total=Sum('amount_paid'))['total'] or Decimal('0.00')

        cash_sales_split = shift_cash_sales_qs.filter(
            payment_method__iexact='split'
        ).aggregate(total=Sum('split_cash_amount'))['total'] or Decimal('0.00')

        # Cash collected from partial / due orders at the time of checkout
        cash_sales_partial_initial = shift_cash_sales_qs.filter(
            payment_method__iexact='partial',
            initial_payment_method__iexact='cash'
        ).aggregate(total=Sum('amount_paid'))['total'] or Decimal('0.00')

        # Cash collected from subsequent due settlements during this shift
        shift_settlement_cash_qs = OrderPaymentTransaction.objects.filter(
            store_id=store_id,
            payment_method='cash',
            created_at__gte=effective_opened_at
        ).exclude(notes__startswith='Initial')
        if open_shift.cashier_id:
            shift_settlement_cash_qs = shift_settlement_cash_qs.filter(collected_by_id=open_shift.cashier_id)
        shift_settlement_cash = shift_settlement_cash_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

        cash_sales = cash_sales_pure + cash_sales_split + cash_sales_partial_initial + shift_settlement_cash

        # Cash collected from VIP Card recharges & initial issue during this shift
        shift_card_recharges_cash = VIPCardTransaction.objects.filter(
            store_id=store_id,
            payment_method='cash',
            transaction_type__in=[VIPCardTransaction.TYPE_RECHARGE, VIPCardTransaction.TYPE_ISSUE],
            created_at__gte=effective_opened_at
        ).aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

        # Cash refunded from VIP cards during this shift (if any)
        shift_card_refunds_cash = VIPCardTransaction.objects.filter(
            store_id=store_id,
            payment_method='cash',
            transaction_type=VIPCardTransaction.TYPE_REFUND,
            created_at__gte=effective_opened_at
        ).aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

        net_card_cash = shift_card_recharges_cash - shift_card_refunds_cash

        # Counter cash payouts during this shift
        cash_payouts_qs = CounterPayout.objects.filter(
            store_id=store_id,
            payment_method__iexact='cash',
            paid_at__gte=effective_opened_at
        )
        if open_shift.pk:
            shift_tagged_payouts = cash_payouts_qs.filter(register_shift=open_shift)
            if shift_tagged_payouts.exists():
                cash_payouts_qs = shift_tagged_payouts

        cash_payouts = cash_payouts_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

        expected_cash = (open_shift.opening_cash + cash_sales + net_card_cash - cash_payouts).quantize(Decimal('0.01'))

        # Count total cash transactions
        cash_orders_count = shift_cash_sales_qs.filter(
            payment_method__in=['cash', 'split']
        ).count()

        cash_payouts_count = cash_payouts_qs.count()

        data = DailyRegisterShiftSerializer(open_shift).data
        data['live_cash_sales'] = float(cash_sales)
        data['live_card_recharge_cash'] = float(shift_card_recharges_cash)
        data['live_card_refund_cash'] = float(shift_card_refunds_cash)
        data['live_cash_payouts'] = float(cash_payouts)
        data['live_expected_cash'] = float(expected_cash)
        data['cash_sales_amount'] = float(cash_sales)
        data['card_recharge_cash_amount'] = float(shift_card_recharges_cash)
        data['cash_payouts_amount'] = float(cash_payouts)
        data['expected_cash'] = float(expected_cash)
        data['cash_orders_count'] = cash_orders_count
        data['cash_payouts_count'] = cash_payouts_count

        return Response({
            'has_open_shift': True,
            'shift': data,
            'active_shift': data
        }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='open-shift')
    def open_shift(self, request):
        """
        Starts the day / opens the cash counter register by recording Day-Start opening cash float.
        Binds the shift to the authenticated cashier ID to prevent cross-cashier conflicts.
        """
        store_id = request.data.get('store') or request.data.get('store_id')
        staff_member = self.get_staff_from_request(request)
        if not store_id and staff_member and staff_member.store:
            store_id = staff_member.store.id

        if not store_id:
            store_obj = Store.objects.first()
            store_id = store_obj.id if store_obj else None

        if not store_id:
            return Response({'error': 'Store ID is required to open a register shift.'}, status=status.HTTP_400_BAD_REQUEST)

        # Check if an open shift already exists for THIS cashier with atomic lock
        with transaction.atomic():
            if staff_member:
                existing_open = DailyRegisterShift.objects.select_for_update().filter(
                    store_id=store_id,
                    cashier=staff_member,
                    status=DailyRegisterShift.STATUS_OPEN
                ).first()
                if not existing_open:
                    # Also check if a legacy unassigned shift has matching name
                    existing_open = DailyRegisterShift.objects.select_for_update().filter(
                        store_id=store_id,
                        cashier__isnull=True,
                        cashier_name__iexact=staff_member.name,
                        status=DailyRegisterShift.STATUS_OPEN
                    ).first()
            else:
                existing_open = DailyRegisterShift.objects.select_for_update().filter(
                    store_id=store_id,
                    status=DailyRegisterShift.STATUS_OPEN
                ).first()

            if existing_open:
                return Response({
                    'error': f'Register is already open with Shift #{existing_open.shift_number}. Please close your active shift before opening a new one.',
                    'shift': DailyRegisterShiftSerializer(existing_open).data
                }, status=status.HTTP_400_BAD_REQUEST)

            opening_cash_raw = request.data.get('opening_cash', 0)
            try:
                opening_cash = Decimal(str(opening_cash_raw)).quantize(Decimal('0.01'))
                if opening_cash < Decimal('0.00'):
                    raise ValueError()
            except Exception:
                return Response({'error': 'Invalid opening cash amount.'}, status=status.HTTP_400_BAD_REQUEST)

            cashier_name = staff_member.name if staff_member else (request.data.get('cashier_name') or request.data.get('opened_by_name') or "Cashier")
            opening_notes = request.data.get('opening_notes', '')

            opened_at_raw = request.data.get('opened_at') or request.data.get('date_time')
            opened_at = timezone.now()
            if opened_at_raw:
                try:
                    dt = parse_datetime(str(opened_at_raw))
                    if dt:
                        if timezone.is_naive(dt):
                            dt = timezone.make_aware(dt, timezone.get_current_timezone())
                        if dt <= timezone.now() + timedelta(minutes=1):
                            opened_at = dt
                except Exception:
                    pass

            shift = DailyRegisterShift.objects.create(
                store_id=store_id,
                cashier=staff_member,
                cashier_name=cashier_name,
                opening_cash=opening_cash,
                expected_cash=opening_cash,
                opening_notes=opening_notes,
                status=DailyRegisterShift.STATUS_OPEN,
                opened_at=opened_at
            )

        return Response(DailyRegisterShiftSerializer(shift).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='close-shift')
    def close_shift(self, request, pk=None):
        """
        Ends the day / closes the cash register shift by reconciling counted cash vs expected cash.
        Strictly enforces that cashiers can ONLY close their own open shift,
        preventing accidental or unauthorized closure of another person's shift.
        """
        closing_cash_raw = request.data.get('closing_cash_counted')
        if closing_cash_raw is None:
            return Response({'error': 'closing_cash_counted is required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            closing_cash = Decimal(str(closing_cash_raw)).quantize(Decimal('0.01'))
            if closing_cash < Decimal('0.00'):
                raise ValueError()
        except Exception:
            return Response({'error': 'Invalid closing cash counted amount.'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            shift_obj = self.get_object()
            shift = DailyRegisterShift.objects.select_for_update().get(pk=shift_obj.pk)
            if shift.status == DailyRegisterShift.STATUS_CLOSED:
                return Response({'error': f'Shift #{shift.shift_number} is already closed and reconciled.'}, status=status.HTTP_400_BAD_REQUEST)

            staff_member = self.get_staff_from_request(request)

            # Security authorization check: Cashier can only close their own shift, unless store Owner / Manager
            if staff_member and shift.cashier and shift.cashier != staff_member:
                is_authorized_manager = (
                    getattr(staff_member, 'is_owner', False) or
                    (staff_member.role and (getattr(staff_member.role, 'is_owner', False) or staff_member.role.name in ['Owner', 'Manager', 'Admin']))
                )
                if not is_authorized_manager:
                    return Response({
                        'error': f'Permission Denied: Shift #{shift.shift_number} was opened by {shift.cashier_name}. You cannot end another cashier\'s shift.'
                    }, status=status.HTTP_403_FORBIDDEN)

            closed_at_raw = request.data.get('closed_at') or request.data.get('date_time')
            close_time = timezone.now()
            if closed_at_raw:
                try:
                    dt = parse_datetime(str(closed_at_raw))
                    if dt:
                        if timezone.is_naive(dt):
                            dt = timezone.make_aware(dt, timezone.get_current_timezone())
                        close_time = dt
                except Exception:
                    pass

            effective_opened_at = shift.opened_at
            if effective_opened_at > close_time:
                effective_opened_at = close_time

            # Compute final sales and payouts during this exact shift (strictly isolated to this cashier's sales)
            shift_cash_sales_qs = SaleOrder.objects.filter(
                Q(store=shift.store, created_at__gte=effective_opened_at, created_at__lte=close_time) &
                ~Q(status='cancelled') &
                ~Q(invoice_number__startswith='RET-') &
                Q(is_backdated=False)
            )
            if shift.cashier_id:
                shift_cash_sales_qs = shift_cash_sales_qs.filter(cashier_id=shift.cashier_id)

            cash_sales_pure = shift_cash_sales_qs.filter(
                payment_method__iexact='cash'
            ).aggregate(total=Sum('amount_paid'))['total'] or Decimal('0.00')

            cash_sales_split = shift_cash_sales_qs.filter(
                payment_method__iexact='split'
            ).aggregate(total=Sum('split_cash_amount'))['total'] or Decimal('0.00')

            # Cash collected from partial / due orders at the time of checkout
            cash_sales_partial_initial = shift_cash_sales_qs.filter(
                payment_method__iexact='partial',
                initial_payment_method__iexact='cash'
            ).aggregate(total=Sum('amount_paid'))['total'] or Decimal('0.00')

            # Cash collected from subsequent due settlements during this shift
            shift_settlement_cash_qs = OrderPaymentTransaction.objects.filter(
                store=shift.store,
                payment_method='cash',
                created_at__gte=effective_opened_at,
                created_at__lte=close_time
            ).exclude(notes__startswith='Initial')
            if shift.cashier_id:
                shift_settlement_cash_qs = shift_settlement_cash_qs.filter(collected_by_id=shift.cashier_id)
            shift_settlement_cash = shift_settlement_cash_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

            cash_sales = cash_sales_pure + cash_sales_split + cash_sales_partial_initial + shift_settlement_cash

            # Cash collected from VIP Card recharges & initial issue during this shift
            shift_card_recharges_cash = VIPCardTransaction.objects.filter(
                store=shift.store,
                payment_method='cash',
                transaction_type__in=[VIPCardTransaction.TYPE_RECHARGE, VIPCardTransaction.TYPE_ISSUE],
                created_at__gte=effective_opened_at,
                created_at__lte=close_time
            ).aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

            # Cash refunded from VIP cards during this shift (if any)
            shift_card_refunds_cash = VIPCardTransaction.objects.filter(
                store=shift.store,
                payment_method='cash',
                transaction_type=VIPCardTransaction.TYPE_REFUND,
                created_at__gte=effective_opened_at,
                created_at__lte=close_time
            ).aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

            net_card_cash = shift_card_recharges_cash - shift_card_refunds_cash

            cash_payouts_qs = CounterPayout.objects.filter(
                store=shift.store,
                payment_method__iexact='cash',
                paid_at__gte=effective_opened_at,
                paid_at__lte=close_time
            )
            if shift.pk:
                shift_tagged_payouts = cash_payouts_qs.filter(register_shift=shift)
                if shift_tagged_payouts.exists():
                    cash_payouts_qs = shift_tagged_payouts

            cash_payouts = cash_payouts_qs.aggregate(total=Sum('amount'))['total'] or Decimal('0.00')

            expected_cash = (shift.opening_cash + cash_sales + net_card_cash - cash_payouts).quantize(Decimal('0.01'))
            cash_diff = (closing_cash - expected_cash).quantize(Decimal('0.01'))

            closed_by_name = staff_member.name if staff_member else (request.data.get('closed_by_name') or "Cashier")
            closing_notes = request.data.get('closing_notes', '')

            shift.closing_cash_counted = closing_cash
            shift.cash_sales_amount = cash_sales
            shift.cash_payouts_amount = cash_payouts
            shift.expected_cash = expected_cash
            shift.cash_difference = cash_diff
            shift.closing_notes = closing_notes
            shift.closed_by = staff_member
            shift.closed_by_name = closed_by_name
            shift.closed_at = close_time
            shift.status = DailyRegisterShift.STATUS_CLOSED
            shift.save()

        return Response(DailyRegisterShiftSerializer(shift).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='settle-discrepancy')
    def settle_discrepancy(self, request, pk=None):
        """
        Verify and settle or clear a register shift cash discrepancy.
        Updates settlement status, action taken, settlement notes, and manager/staff info.
        Supports 'reopen': true to reverse/reopen the discrepancy for reinvestigation.
        """
        shift = self.get_object()
        reopen = request.data.get('reopen', False)

        if reopen:
            shift.is_discrepancy_settled = False
            shift.settled_at = None
            shift.settled_by = None
            shift.settled_by_name = ""
            shift.settlement_action = ""
            shift.settlement_notes = f"Re-opened: {request.data.get('notes', '')}".strip()
            shift.save()
            return Response(DailyRegisterShiftSerializer(shift).data, status=status.HTTP_200_OK)

        staff_member = getattr(request, 'staff_member', None)
        settled_by_name = request.data.get('settled_by_name') or (staff_member.name if staff_member else "Manager")
        settlement_action = request.data.get('settlement_action', 'approved_loss')
        settlement_notes = request.data.get('settlement_notes', '')

        shift.is_discrepancy_settled = True
        shift.settled_at = timezone.now()
        shift.settled_by = staff_member
        shift.settled_by_name = settled_by_name
        shift.settlement_action = settlement_action
        shift.settlement_notes = settlement_notes
        shift.save()

        return Response(DailyRegisterShiftSerializer(shift).data, status=status.HTTP_200_OK)


class DashboardAnalyticsView(APIView):
    """
    API endpoint to retrieve retail dashboard analytics for a given date range.
    Accepts start_date/end_date (YYYY-MM-DD) as primary params; falls back to year/month.
    
    Supports server-side lazy pagination per section:
    - section: 'overview' | 'best_selling' | 'low_selling' | 'fast_movers' | 'stock_depletion'
    - page: int (1-indexed)
    - page_size: int (e.g. 10, 25, 50, 100)
    - sort: str (e.g. 'units_sold', 'revenue', 'gross_profit', 'tied_capital', 'urgency', etc.)
    - filter: str (e.g. 'all', 'dead', 'slow', 'out', 'critical', 'depleting')
    - search: str (text search by name or uid)
    
    When section is omitted or 'all', returns full payload for complete backward compatibility.
    """
    def get(self, request, *args, **kwargs):
        store_id = request.query_params.get('store_id')
        start_date = request.query_params.get('start_date')
        end_date = request.query_params.get('end_date')
        year = request.query_params.get('year')
        month = request.query_params.get('month')

        # Fast in-process LocMemCache (NO Redis needed)
        # Allows overview + the 4 parallel section queries to share the exact same calculation
        from django.core.cache import cache
        dash_cache_key = f"dash_raw_st{store_id}_y{year}_m{month}_sd{start_date}_ed{end_date}"
        data = cache.get(dash_cache_key)
        if data is None:
            data = get_dashboard_analytics(
                store_id=store_id,
                start_date=start_date,
                end_date=end_date,
                year=year,
                month=month,
            )
            try:
                cache.set(dash_cache_key, data, timeout=15)
            except Exception:
                pass

        section = request.query_params.get('section', '').strip().lower()
        if not section or section in ('all', 'full'):
            return Response(data, status=status.HTTP_200_OK)

        # Overview section: Return KPI metrics, charts, timeline, and counts without sending full product arrays
        if section == 'overview':
            fast_movers_count = len([p for p in data.get('best_selling_products', []) if (p.get('units_sold') or 0) > 0])
            return Response({
                'meta': data.get('meta', {}),
                'overview': data.get('overview', {}),
                'category_analytics': data.get('category_analytics', []),
                'subcategory_analytics': data.get('subcategory_analytics', []),
                'daily_timeline': data.get('daily_timeline', []),
                'counts': {
                    'best_selling_total': len(data.get('best_selling_products', [])),
                    'low_selling_total': len(data.get('low_selling_products', [])),
                    'fast_movers_total': fast_movers_count,
                    'stock_depletion_total': len(data.get('stock_depletion_products', [])),
                }
            }, status=status.HTTP_200_OK)

        # Handle paginated product sections
        try:
            page = max(1, int(request.query_params.get('page', 1)))
        except (ValueError, TypeError):
            page = 1

        try:
            page_size = max(1, min(200, int(request.query_params.get('page_size', 10))))
        except (ValueError, TypeError):
            page_size = 10

        search_q = request.query_params.get('search', '').strip().lower()
        sort_by = request.query_params.get('sort', '').strip()
        filter_val = request.query_params.get('filter', '').strip().lower()

        items = []

        if section in ('best_selling', 'bestsellers'):
            items = list(data.get('best_selling_products', []))
            if search_q:
                items = [p for p in items if search_q in (p.get('name') or '').lower() or search_q in (p.get('uid') or '').lower()]
            if sort_by == 'units_sold':
                items.sort(key=lambda p: p.get('units_sold') or 0, reverse=True)
            elif sort_by == 'revenue':
                items.sort(key=lambda p: p.get('revenue') or 0, reverse=True)
            elif sort_by == 'gross_profit':
                items.sort(key=lambda p: p.get('gross_profit') or 0, reverse=True)

        elif section in ('low_selling', 'slow_moving'):
            items = list(data.get('low_selling_products', []))
            if filter_val == 'dead':
                items = [p for p in items if (p.get('units_sold') or 0) == 0]
            elif filter_val == 'slow':
                items = [p for p in items if (p.get('units_sold') or 0) > 0]
            if search_q:
                items = [p for p in items if search_q in (p.get('name') or '').lower() or search_q in (p.get('uid') or '').lower()]
            if sort_by == 'tied_capital':
                items.sort(key=lambda p: (p.get('current_stock') or 0) * (p.get('unit_cost_price') or p.get('cost_price') or 0), reverse=True)
            elif sort_by == 'quantity':
                items.sort(key=lambda p: p.get('current_stock') or 0, reverse=True)
            elif sort_by == 'revenue':
                items.sort(key=lambda p: p.get('revenue_generated') or p.get('revenue') or 0)

        elif section in ('fast_movers', 'fast_moving'):
            days_in_period = data.get('meta', {}).get('days_in_period', 30)
            elapsed = data.get('meta', {}).get('elapsed_days', 0)
            velocity_days = elapsed if elapsed > 0 else days_in_period
            base_best = [p for p in data.get('best_selling_products', []) if (p.get('units_sold') or 0) > 0]
            for p in base_best:
                u_sold = p.get('units_sold') or 0
                vel = round(u_sold / float(velocity_days), 2)
                stock_left = p.get('current_stock') or 0
                days_left = round(stock_left / vel) if (stock_left > 0 and vel > 0) else None
                item_copy = dict(p)
                item_copy['daily_velocity'] = vel
                item_copy['est_days_left'] = days_left
                items.append(item_copy)

            if search_q:
                items = [p for p in items if search_q in (p.get('name') or '').lower() or search_q in (p.get('uid') or '').lower()]
            if sort_by == 'units_sold':
                items.sort(key=lambda p: p.get('units_sold') or 0, reverse=True)
            elif sort_by == 'revenue':
                items.sort(key=lambda p: p.get('revenue') or 0, reverse=True)
            elif sort_by == 'velocity':
                items.sort(key=lambda p: p.get('daily_velocity') or 0, reverse=True)
            else:
                items.sort(key=lambda p: p.get('daily_velocity') or 0, reverse=True)

        elif section in ('stock_depletion', 'out_of_stock'):
            urgency_rank = {'out_of_stock': 0, 'critically_low': 1, 'depleting_fast': 2, 'low_stock': 3, 'healthy': 4}
            base_depletion = []
            for p in data.get('stock_depletion_products', []):
                stock_qty = p.get('current_stock') or 0
                units = p.get('units_sold') or p.get('units_sold_this_month') or 0
                status_key = p.get('stock_status') or p.get('status')
                if not status_key:
                    if stock_qty <= 0:
                        status_key = 'out_of_stock'
                    elif stock_qty <= 5:
                        status_key = 'critically_low'
                    elif units >= 5:
                        status_key = 'depleting_fast'
                    else:
                        status_key = 'low_stock'
                item_copy = dict(p)
                item_copy['stock_status'] = status_key
                item_copy['units_sold'] = units
                base_depletion.append(item_copy)

            if filter_val == 'out':
                base_depletion = [p for p in base_depletion if p.get('stock_status') == 'out_of_stock' or (p.get('current_stock') or 0) <= 0]
            elif filter_val == 'critical':
                base_depletion = [p for p in base_depletion if p.get('stock_status') == 'critically_low' or (0 < (p.get('current_stock') or 0) <= 5)]
            elif filter_val == 'depleting':
                base_depletion = [p for p in base_depletion if p.get('stock_status') == 'depleting_fast']

            if search_q:
                base_depletion = [p for p in base_depletion if search_q in (p.get('name') or '').lower() or search_q in (p.get('uid') or '').lower()]

            if sort_by == 'urgency':
                base_depletion.sort(key=lambda p: urgency_rank.get(p.get('stock_status'), 5))
            elif sort_by == 'units_sold':
                base_depletion.sort(key=lambda p: p.get('units_sold') or 0, reverse=True)
            elif sort_by == 'stock':
                base_depletion.sort(key=lambda p: p.get('current_stock') or 0)
            items = base_depletion

        total_count = len(items)
        import math
        total_pages = max(1, math.ceil(total_count / float(page_size)))
        start_idx = (page - 1) * page_size
        end_idx = start_idx + page_size
        paged_results = items[start_idx:end_idx]

        return Response({
            'count': total_count,
            'total_pages': total_pages,
            'current_page': page,
            'page_size': page_size,
            'results': paged_results,
        }, status=status.HTTP_200_OK)


class ExpiryAnalyticsView(APIView):
    """
    API endpoint for current inventory expiry intelligence.
    Returns items with expiry dates categorised by urgency: expired, critical,
    warning, notice, and ok — sorted most urgent first.
    """
    def get(self, request, *args, **kwargs):
        store_id = request.query_params.get('store_id')
        data = get_expiry_analytics(store_id=store_id)
        return Response(data, status=status.HTTP_200_OK)


class WhatsAppWebhookView(APIView):
    """
    Meta WhatsApp Cloud API Webhook endpoint.
    - GET: Responds to Meta verification handshake (hub.mode, hub.verify_token, hub.challenge)
    - POST: Receives real-time delivery statuses (sent, delivered, read) and message updates
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request, *args, **kwargs):
        hub_mode = request.query_params.get('hub.mode')
        hub_verify_token = request.query_params.get('hub.verify_token')
        hub_challenge = request.query_params.get('hub.challenge')

        from inventory.whatsapp_service import handle_whatsapp_webhook_verification
        is_valid, challenge = handle_whatsapp_webhook_verification(hub_mode, hub_verify_token, hub_challenge)
        if is_valid:
            return HttpResponse(challenge, content_type='text/plain', status=200)
        return HttpResponse('Verification failed', content_type='text/plain', status=403)

    def post(self, request, *args, **kwargs):
        from inventory.whatsapp_service import process_whatsapp_webhook_event
        process_whatsapp_webhook_event(request.data)
        # Meta requires an immediate 200 OK response to prevent retry bombardment
        return Response({'status': 'received'}, status=status.HTTP_200_OK)


@method_decorator(csrf_exempt, name='dispatch')
class VisionJobClaimView(APIView):
    """
    Machine-to-machine endpoint for the local Qwen2.5-VL pull worker:
    POST /api/inventory/vision-jobs/claim/
    Authenticated exclusively via Authorization: Bearer <VISION_WORKER_TOKEN>.
    """
    authentication_classes = []
    permission_classes = []
    throttle_classes = []

    def post(self, request, *args, **kwargs):
        auth_header = request.META.get('HTTP_AUTHORIZATION', '')
        if not verify_vision_worker_token(auth_header):
            return Response({'error': 'Unauthorized'}, status=status.HTTP_401_UNAUTHORIZED)

        worker_id = str(request.data.get('worker_id') or 'default-worker').strip()
        job_payload = claim_next_vision_job(worker_id=worker_id)
        if not job_payload:
            return Response(status=status.HTTP_204_NO_CONTENT)
        return Response(job_payload, status=status.HTTP_200_OK)


@method_decorator(csrf_exempt, name='dispatch')
class VisionJobCompleteView(APIView):
    """
    Machine-to-machine endpoint for the local Qwen2.5-VL pull worker:
    POST /api/inventory/vision-jobs/<job_id>/complete/
    Authenticated exclusively via Authorization: Bearer <VISION_WORKER_TOKEN>.
    """
    authentication_classes = []
    permission_classes = []
    throttle_classes = []

    def post(self, request, job_id, *args, **kwargs):
        auth_header = request.META.get('HTTP_AUTHORIZATION', '')
        if not verify_vision_worker_token(auth_header):
            return Response({'error': 'Unauthorized'}, status=status.HTTP_401_UNAUTHORIZED)

        payload = request.data if isinstance(request.data, dict) else {}
        http_status, body = complete_vision_job(job_id=job_id, payload=payload)
        return Response(body, status=http_status)

