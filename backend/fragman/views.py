import io
from datetime import datetime
from decimal import Decimal
from django.db import transaction
from django.db.models import Q, Count, Sum, ProtectedError
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import viewsets, status, mixins
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.exceptions import ValidationError

from .models import (
    FragmanSequence,
    FragmanStoreConfig,
    FragmanRawMaterial,
    FragmanRawMaterialMovement,
    FragmanPerfumePreset,
    FragmanPresetBottlePrice,
    FragmanProduct,
    FragmanProductionBatch,
    FragmanCustomer,
    FragmanVIPCardTransaction,
    FragmanSaleOrder,
    FragmanSaleOrderItem,
    FragmanOrderPaymentTransaction,
    FragmanSaleOrderEditLog,
    FragmanCounterPayout,
    FragmanDailyRegisterShift,
    FragmanOperatingExpense,
    FragmanOwnerExpenseRecord,
    FragmanExpenseAttachment,
    FragmanAuditLog,
)
from .serializers import (
    FragmanStoreConfigSerializer,
    FragmanRawMaterialSerializer,
    FragmanRawMaterialMovementSerializer,
    FragmanPerfumePresetSerializer,
    FragmanProductSerializer,
    FragmanProductionBatchSerializer,
    FragmanCustomerSerializer,
    FragmanVIPCardTransactionSerializer,
    FragmanSaleOrderSerializer,
    FragmanAuditLogSerializer,
    FragmanCounterPayoutSerializer,
    FragmanDailyRegisterShiftSerializer,
    FragmanOperatingExpenseSerializer,
    FragmanOwnerExpenseRecordSerializer,
    FragmanSaleOrderEditLogSerializer,
)
from .permissions import HasFragmanAccess, is_fragman_admin_or_owner, is_fragman_head_cashier_or_owner, is_fragman_strict_admin
from .services.production import produce_perfume_batch, reverse_production_batch
from .services.analytics import compute_fragman_financial_analysis, compute_fragman_product_analytics
from .whatsapp_service import send_fragman_whatsapp_receipt
from .services.audit import record_fragman_audit


def _staff_meta(request):
    staff = getattr(request, 'staff_member', None)
    return (
        getattr(staff, 'staff_id', '') or '',
        getattr(staff, 'name', '') or 'Staff',
    )


class FragmanStoreConfigView(APIView):
    permission_classes = [HasFragmanAccess]

    def get(self, request):
        cfg = FragmanStoreConfig.get_active_config()
        return Response(FragmanStoreConfigSerializer(cfg).data)

    def patch(self, request):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_admin_or_owner(staff):
            return Response(
                {"detail": "Only Owners or Managers can update Fragman store & print settings."},
                status=status.HTTP_403_FORBIDDEN,
            )
        cfg = FragmanStoreConfig.get_active_config()
        serializer = FragmanStoreConfigSerializer(cfg, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    put = patch


class FragmanOverviewView(APIView):
    permission_classes = [HasFragmanAccess]

    def get(self, request):
        raw_materials = FragmanRawMaterial.objects.filter(is_active=True)
        oils_ml = raw_materials.filter(material_type=FragmanRawMaterial.TYPE_OIL).aggregate(t=Sum('stock_qty'))['t'] or Decimal('0.000')
        alcohol_ml = raw_materials.filter(material_type=FragmanRawMaterial.TYPE_ALCOHOL).aggregate(t=Sum('stock_qty'))['t'] or Decimal('0.000')
        low_stock_count = sum(1 for rm in raw_materials if Decimal(rm.stock_qty) <= Decimal(rm.low_stock_threshold))
        raw_value = sum((Decimal(rm.stock_qty) * Decimal(rm.cost_per_unit) for rm in raw_materials), Decimal('0.00')).quantize(Decimal('0.01'))

        active_batches = FragmanProductionBatch.objects.filter(
            status=FragmanProductionBatch.STATUS_ACTIVE,
            volume_remaining_ml__gt=0,
        )
        finished_oil_ml = Decimal('0.000')
        in_store_ml = Decimal('0.000')
        in_storage_ml = Decimal('0.000')
        by_perfume = {}

        for b in active_batches:
            rem_ml = Decimal(b.volume_remaining_ml or 0)
            finished_oil_ml += rem_ml
            if b.location == FragmanProductionBatch.LOCATION_STORAGE:
                in_storage_ml += rem_ml
            else:
                in_store_ml += rem_ml

            pname = b.preset_name_snapshot or 'Other'
            if pname not in by_perfume:
                by_perfume[pname] = {
                    'preset_id': b.preset_id,
                    'perfume_name': pname,
                    'total_ml': Decimal('0.000'),
                    'in_store_ml': Decimal('0.000'),
                    'in_storage_ml': Decimal('0.000'),
                    'active_batches': 0,
                }
            by_perfume[pname]['total_ml'] += rem_ml
            if b.location == FragmanProductionBatch.LOCATION_STORAGE:
                by_perfume[pname]['in_storage_ml'] += rem_ml
            else:
                by_perfume[pname]['in_store_ml'] += rem_ml
            by_perfume[pname]['active_batches'] += 1

        finished_by_perfume = sorted(
            [
                {
                    'preset_id': v['preset_id'],
                    'perfume_name': v['perfume_name'],
                    'total_ml': float(v['total_ml']),
                    'in_store_ml': float(v['in_store_ml']),
                    'in_storage_ml': float(v['in_storage_ml']),
                    'active_batches': v['active_batches'],
                }
                for v in by_perfume.values()
            ],
            key=lambda x: -x['total_ml'],
        )

        sales_qs = FragmanSaleOrder.objects.filter(is_superseded=False).exclude(status='cancelled')
        total_sales_count = sales_qs.count()
        total_revenue = sales_qs.exclude(status='refunded').aggregate(t=Sum('total_amount'))['t'] or Decimal('0.00')

        return Response({
            'raw_materials_count': raw_materials.count(),
            'oils_stock_ml': float(oils_ml),
            'alcohol_stock_ml': float(alcohol_ml),
            'raw_inventory_value': float(raw_value),
            'low_stock_count': low_stock_count,
            'finished_oil_ml': float(finished_oil_ml),
            'in_store_ml': float(in_store_ml),
            'in_storage_ml': float(in_storage_ml),
            'finished_by_perfume': finished_by_perfume,
            'active_batches_count': active_batches.count(),
            'total_sales_count': total_sales_count,
            'total_revenue': float(total_revenue),
        })


class FragmanRawMaterialViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanRawMaterialSerializer

    def get_queryset(self):
        qs = FragmanRawMaterial.objects.all()
        mtype = self.request.query_params.get('material_type')
        search = (self.request.query_params.get('search') or '').strip()
        active_only = self.request.query_params.get('active_only', 'true').lower()
        if active_only == 'true':
            qs = qs.filter(is_active=True)
        if mtype and mtype != 'all':
            qs = qs.filter(material_type=mtype)
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(sku__icontains=search) | Q(supplier_name__icontains=search))
        return qs

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            used_in = list(instance.preset_usages.values_list('preset__name', flat=True).distinct())
            preset_list = ', '.join(used_in) if used_in else 'one or more perfume presets'
            return Response(
                {"detail": f"Cannot delete '{instance.name}' because it is used in: {preset_list}. Remove it from those presets first."},
                status=status.HTTP_400_BAD_REQUEST,
            )

    def perform_create(self, serializer):
        rm = serializer.save()
        if Decimal(rm.stock_qty or 0) > 0:
            staff_id, staff_name = _staff_meta(self.request)
            FragmanRawMaterialMovement.objects.create(
                raw_material=rm,
                movement_type=FragmanRawMaterialMovement.MOVE_PURCHASE,
                quantity_change=rm.stock_qty,
                balance_after=rm.stock_qty,
                unit_cost_snapshot=rm.cost_per_unit,
                total_cost_impact=(Decimal(rm.stock_qty) * Decimal(rm.cost_per_unit)).quantize(Decimal('0.01')),
                reference='INITIAL-STOCK',
                performed_by_staff_id=staff_id,
                performed_by_name=staff_name,
                notes='Initial stock on creation',
            )
        record_fragman_audit(
            self.request,
            module='raw_material',
            action='create',
            entity_type='FragmanRawMaterial',
            entity_id=rm.id,
            entity_ref=rm.sku or rm.name,
            summary=f"Added raw material {rm.name} ({rm.stock_qty} {rm.unit})",
            after_data={'name': rm.name, 'material_type': rm.material_type, 'stock_qty': str(rm.stock_qty), 'cost_per_unit': str(rm.cost_per_unit)},
        )

    @action(detail=True, methods=['post'])
    def restock(self, request, pk=None):
        """
        Adds stock to a raw material and recalculates weighted-average cost_per_unit.
        Accepts either `unit_cost` OR `total_cost` + `quantity`.
        """
        staff_id, staff_name = _staff_meta(request)
        try:
            qty = Decimal(str(request.data.get('quantity', '0')))
        except Exception:
            raise ValidationError({"quantity": "Invalid quantity."})
        if qty <= 0:
            raise ValidationError({"quantity": "Restock quantity must be positive."})

        total_cost_raw = request.data.get('total_cost')
        unit_cost_raw = request.data.get('unit_cost')
        reference = (request.data.get('reference') or '').strip()
        notes = (request.data.get('notes') or '').strip()

        with transaction.atomic():
            rm = FragmanRawMaterial.objects.select_for_update().get(pk=pk)
            if total_cost_raw not in (None, ''):
                total_cost = Decimal(str(total_cost_raw))
                new_unit_cost = (total_cost / qty).quantize(Decimal('0.0001'))
            elif unit_cost_raw not in (None, ''):
                new_unit_cost = Decimal(str(unit_cost_raw)).quantize(Decimal('0.0001'))
                total_cost = (qty * new_unit_cost).quantize(Decimal('0.01'))
            else:
                new_unit_cost = Decimal(rm.cost_per_unit)
                total_cost = (qty * new_unit_cost).quantize(Decimal('0.01'))

            old_qty = Decimal(rm.stock_qty or 0)
            old_val = old_qty * Decimal(rm.cost_per_unit or 0)
            new_qty = (old_qty + qty).quantize(Decimal('0.001'))
            weighted_cost = ((old_val + total_cost) / new_qty).quantize(Decimal('0.0001')) if new_qty > 0 else new_unit_cost

            rm.stock_qty = new_qty
            rm.cost_per_unit = weighted_cost
            rm.save(update_fields=['stock_qty', 'cost_per_unit', 'updated_at'])

            FragmanRawMaterialMovement.objects.create(
                raw_material=rm,
                movement_type=FragmanRawMaterialMovement.MOVE_PURCHASE,
                quantity_change=qty,
                balance_after=new_qty,
                unit_cost_snapshot=new_unit_cost,
                total_cost_impact=total_cost,
                reference=reference or 'RESTOCK',
                performed_by_staff_id=staff_id,
                performed_by_name=staff_name,
                notes=notes or f"Restocked {qty} {rm.unit} @ ₹{new_unit_cost}/{rm.unit}",
            )
        return Response(FragmanRawMaterialSerializer(rm).data)

    @action(detail=True, methods=['post'])
    def adjust(self, request, pk=None):
        """Manual stock adjustment or wastage write-off."""
        staff_id, staff_name = _staff_meta(request)
        try:
            delta = Decimal(str(request.data.get('quantity_change', '0')))
        except Exception:
            raise ValidationError({"quantity_change": "Invalid adjustment amount."})
        if delta == 0:
            raise ValidationError({"quantity_change": "Adjustment cannot be zero."})
        mtype = request.data.get('movement_type') or (
            FragmanRawMaterialMovement.MOVE_WASTAGE if delta < 0 else FragmanRawMaterialMovement.MOVE_ADJUSTMENT
        )
        notes = (request.data.get('notes') or '').strip()

        with transaction.atomic():
            rm = FragmanRawMaterial.objects.select_for_update().get(pk=pk)
            new_qty = (Decimal(rm.stock_qty) + delta).quantize(Decimal('0.001'))
            if new_qty < 0:
                raise ValidationError({"detail": f"Cannot deduct {abs(delta)} {rm.unit}; only {rm.stock_qty} {rm.unit} available."})
            rm.stock_qty = new_qty
            rm.save(update_fields=['stock_qty', 'updated_at'])

            FragmanRawMaterialMovement.objects.create(
                raw_material=rm,
                movement_type=mtype,
                quantity_change=delta,
                balance_after=new_qty,
                unit_cost_snapshot=rm.cost_per_unit,
                total_cost_impact=(delta * Decimal(rm.cost_per_unit)).quantize(Decimal('0.01')),
                reference=request.data.get('reference') or 'ADJUSTMENT',
                performed_by_staff_id=staff_id,
                performed_by_name=staff_name,
                notes=notes,
            )
        return Response(FragmanRawMaterialSerializer(rm).data)


class FragmanRawMaterialMovementViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanRawMaterialMovementSerializer

    def get_queryset(self):
        qs = FragmanRawMaterialMovement.objects.select_related('raw_material').all()
        rm_id = self.request.query_params.get('raw_material')
        if rm_id:
            qs = qs.filter(raw_material_id=rm_id)
        return qs[:300]


class FragmanPerfumePresetViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanPerfumePresetSerializer

    def get_queryset(self):
        qs = FragmanPerfumePreset.objects.prefetch_related('ingredients__raw_material', 'bottle_prices__packaging_material', 'bottle_products').all()
        search = (self.request.query_params.get('search') or '').strip()
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(code__icontains=search) | Q(uid__icontains=search))
        return qs

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            return Response(
                {"detail": f"Cannot delete preset '{instance.name}' because it has existing production batches."},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=['post'])
    def produce(self, request, pk=None):
        """
        Blends bulk fragrance liquid in ml for this preset, deducting exact ml
        from raw materials (oils, alcohol, additives) and creating 1 bulk batch.
        """
        volume_ml = request.data.get('volume_ml')
        location = request.data.get('location', FragmanProductionBatch.LOCATION_STORE)
        notes = request.data.get('notes', '')
        staff = getattr(request, 'staff_member', None)
        batch = produce_perfume_batch(
            preset_id=pk,
            volume_ml=volume_ml,
            location=location,
            staff=staff,
            notes=notes,
        )
        return Response(FragmanProductionBatchSerializer(batch).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['get'])
    def batches(self, request, pk=None):
        """Returns active bulk batches for this fragrance preset (used by POS Batch Selection Popup)."""
        batches = (
            FragmanProductionBatch.objects
            .filter(
                preset_id=pk,
                status=FragmanProductionBatch.STATUS_ACTIVE,
                volume_remaining_ml__gt=0,
            )
            .order_by('made_at', 'id')
        )
        return Response(FragmanProductionBatchSerializer(batches, many=True).data)

    @action(detail=False, methods=['get'], url_path='by-uid')
    def by_uid(self, request):
        uid = (request.query_params.get('uid') or '').strip()
        if not uid:
            return Response({"detail": "UID is required."}, status=status.HTTP_400_BAD_REQUEST)
        preset = FragmanPerfumePreset.objects.filter(Q(uid__iexact=uid) | Q(code__iexact=uid), is_active=True).first()
        if not preset:
            return Response({"detail": f"No Fragman fragrance found for '{uid}'."}, status=status.HTTP_404_NOT_FOUND)
        return Response(FragmanPerfumePresetSerializer(preset).data)


class FragmanProductionBatchViewSet(
    mixins.RetrieveModelMixin,
    mixins.ListModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanProductionBatchSerializer

    def get_queryset(self):
        qs = FragmanProductionBatch.objects.select_related('preset', 'product').all()
        product_id = self.request.query_params.get('product')
        preset_id = self.request.query_params.get('preset')
        status_filter = self.request.query_params.get('status')
        location_filter = self.request.query_params.get('location')
        search = (self.request.query_params.get('search') or '').strip()
        if product_id:
            qs = qs.filter(product_id=product_id)
        if preset_id:
            qs = qs.filter(preset_id=preset_id)
        if status_filter and status_filter != 'all':
            qs = qs.filter(status=status_filter)
        if location_filter and location_filter != 'all':
            qs = qs.filter(location=location_filter)
        if search:
            qs = qs.filter(
                Q(batch_number__icontains=search)
                | Q(preset_name_snapshot__icontains=search)
                | Q(product_name_snapshot__icontains=search)
            )
        return qs

    @action(detail=True, methods=['post'], url_path='toggle-location')
    def toggle_location(self, request, pk=None):
        batch = self.get_object()
        prev_loc = batch.location
        requested = request.data.get('location')
        if requested in (FragmanProductionBatch.LOCATION_STORE, FragmanProductionBatch.LOCATION_STORAGE):
            batch.location = requested
        else:
            batch.location = (
                FragmanProductionBatch.LOCATION_STORAGE
                if batch.location == FragmanProductionBatch.LOCATION_STORE
                else FragmanProductionBatch.LOCATION_STORE
            )
        batch.save(update_fields=['location'])
        record_fragman_audit(
            request,
            module='batch',
            action='location_toggle',
            entity_type='FragmanProductionBatch',
            entity_id=batch.id,
            entity_ref=batch.batch_number,
            summary=f"Moved batch {batch.batch_number} from {prev_loc} to {batch.location}",
            before_data={'location': prev_loc},
            after_data={'location': batch.location},
        )
        return Response(FragmanProductionBatchSerializer(batch).data)

    def destroy(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can delete production batches."},
                status=status.HTTP_403_FORBIDDEN,
            )
        batch = self.get_object()
        record_fragman_audit(
            request,
            module='batch',
            action='delete',
            entity_type='FragmanProductionBatch',
            entity_id=batch.id,
            entity_ref=batch.batch_number,
            summary=f"Deleted batch {batch.batch_number} ({batch.preset_name_snapshot})",
            before_data={'batch_number': batch.batch_number, 'preset': batch.preset_name_snapshot, 'volume_remaining_ml': str(batch.volume_remaining_ml)},
        )
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['post'])
    def reverse(self, request, pk=None):
        staff = getattr(request, 'staff_member', None)
        reason = (request.data.get('reason') or '').strip()
        batch = reverse_production_batch(pk, staff=staff, reason=reason)
        record_fragman_audit(
            request,
            module='batch',
            action='reverse',
            entity_type='FragmanProductionBatch',
            entity_id=batch.id,
            entity_ref=batch.batch_number,
            summary=f"Reversed batch {batch.batch_number} and restored raw materials",
            reason=reason,
        )
        return Response(FragmanProductionBatchSerializer(batch).data)


class FragmanProductViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanProductSerializer

    def get_queryset(self):
        qs = FragmanProduct.objects.select_related('preset', 'packaging_material').annotate(
            _active_batches_count=Count(
                'production_batches',
                filter=Q(
                    production_batches__status=FragmanProductionBatch.STATUS_ACTIVE,
                    production_batches__bottles_remaining__gt=0,
                ),
            )
        )
        preset_id = self.request.query_params.get('preset')
        search = (self.request.query_params.get('search') or '').strip()
        active_only = self.request.query_params.get('active_only', 'true').lower()
        if active_only == 'true':
            qs = qs.filter(is_active=True)
        if preset_id:
            qs = qs.filter(preset_id=preset_id)
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(uid__icontains=search) | Q(preset__name__icontains=search))
        return qs

    @action(detail=True, methods=['get'])
    def batches(self, request, pk=None):
        """Returns all in-stock batches for this bottle SKU (used by POS Batch Selection Popup)."""
        batches = (
            FragmanProductionBatch.objects
            .filter(
                product_id=pk,
                status=FragmanProductionBatch.STATUS_ACTIVE,
                bottles_remaining__gt=0,
            )
            .order_by('made_at', 'id')
        )
        return Response(FragmanProductionBatchSerializer(batches, many=True).data)

    @action(detail=False, methods=['get'], url_path='by-uid')
    def by_uid(self, request):
        uid = (request.query_params.get('uid') or '').strip()
        if not uid:
            return Response({"detail": "UID is required."}, status=status.HTTP_400_BAD_REQUEST)
        prod = FragmanProduct.objects.filter(uid__iexact=uid, is_active=True).first()
        if not prod:
            return Response({"detail": f"No Fragman product found for UID '{uid}'."}, status=status.HTTP_404_NOT_FOUND)
        return Response(FragmanProductSerializer(prod).data)

    @action(detail=True, methods=['get'])
    def barcode(self, request, pk=None):
        import barcode as pybarcode
        from barcode.writer import ImageWriter
        prod = self.get_object()
        code128 = pybarcode.get_barcode_class('code128')
        buf = io.BytesIO()
        code128(prod.uid, writer=ImageWriter()).write(buf, options={'module_height': 10.0, 'font_size': 9, 'text_distance': 3.5})
        buf.seek(0)
        return HttpResponse(buf.getvalue(), content_type='image/png')


class FragmanCustomerViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanCustomerSerializer

    def get_queryset(self):
        qs = FragmanCustomer.objects.prefetch_related('sale_orders', 'vip_transactions').all()
        search = (self.request.query_params.get('search') or '').strip()
        flt = (self.request.query_params.get('filter') or 'all').lower()
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(phone__icontains=search) | Q(vip_card_uid__icontains=search))
        if flt == 'vip':
            qs = qs.filter(Q(vip_card_uid__isnull=False) & ~Q(vip_card_uid='') | Q(vip_balance__gt=0))
        elif flt == 'due':
            qs = qs.filter(sale_orders__is_superseded=False, sale_orders__balance_due__gt=0).exclude(sale_orders__status='cancelled').distinct()
        return qs

    def perform_create(self, serializer):
        cust = serializer.save()
        record_fragman_audit(
            self.request,
            module='customer',
            action='create',
            entity_type='FragmanCustomer',
            entity_id=cust.id,
            entity_ref=cust.phone,
            summary=f"Added customer {cust.name or cust.phone}",
            after_data={'name': cust.name, 'phone': cust.phone, 'vip_card_uid': cust.vip_card_uid},
        )

    def perform_update(self, serializer):
        orig = self.get_object()
        before = {'name': orig.name, 'phone': orig.phone, 'email': orig.email, 'gst_number': orig.gst_number, 'vip_card_uid': orig.vip_card_uid, 'notes': orig.notes}
        cust = serializer.save()
        after = {'name': cust.name, 'phone': cust.phone, 'email': cust.email, 'gst_number': cust.gst_number, 'vip_card_uid': cust.vip_card_uid, 'notes': cust.notes}
        record_fragman_audit(
            self.request,
            module='customer',
            action='update',
            entity_type='FragmanCustomer',
            entity_id=cust.id,
            entity_ref=cust.phone,
            summary=f"Updated customer {cust.name or cust.phone}",
            before_data=before,
            after_data=after,
        )

    def destroy(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can delete customers."},
                status=status.HTTP_403_FORBIDDEN,
            )
        cust = self.get_object()
        record_fragman_audit(
            request,
            module='customer',
            action='delete',
            entity_type='FragmanCustomer',
            entity_id=cust.id,
            entity_ref=cust.phone,
            summary=f"Deleted customer {cust.name or cust.phone}",
            before_data={'name': cust.name, 'phone': cust.phone, 'vip_balance': str(cust.vip_balance)},
        )
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['get'], url_path='history')
    def history(self, request, pk=None):
        cust = self.get_object()
        include_superseded = (request.query_params.get('include_superseded', 'false').lower() == 'true')
        orders_qs = (
            FragmanSaleOrder.objects
            .filter(customer=cust)
            .prefetch_related('items', 'payments', 'edit_logs')
            .order_by('-created_at', '-id')
        )
        if not include_superseded:
            orders_qs = orders_qs.filter(is_superseded=False)
        orders_list = list(orders_qs)
        active_orders = [o for o in orders_list if not o.is_superseded and o.status != FragmanSaleOrder.STATUS_CANCELLED]
        non_refund_orders = [o for o in active_orders if o.status != FragmanSaleOrder.STATUS_REFUNDED]

        total_spent = sum((Decimal(o.total_amount or 0) for o in non_refund_orders), Decimal('0.00'))
        balance_due = sum((Decimal(o.balance_due or 0) for o in active_orders), Decimal('0.00'))
        total_bottles = 0
        total_ml = Decimal('0.00')
        perfume_counts = {}
        for o in non_refund_orders:
            for it in o.items.all():
                if it.is_return:
                    continue
                qty = int(it.quantity or 0)
                total_bottles += qty
                total_ml += Decimal(it.bottle_size_ml_snapshot or 0) * Decimal(qty)
                pname = it.preset_name_snapshot or it.item_name
                if pname:
                    perfume_counts[pname] = perfume_counts.get(pname, 0) + qty

        favorite_perfume = max(perfume_counts.items(), key=lambda kv: kv[1])[0] if perfume_counts else '-'
        vip_tx = FragmanVIPCardTransaction.objects.filter(customer=cust).order_by('-created_at', '-id')[:100]

        return Response({
            'customer': FragmanCustomerSerializer(cust).data,
            'orders': FragmanSaleOrderSerializer(orders_list, many=True).data,
            'vip_transactions': FragmanVIPCardTransactionSerializer(vip_tx, many=True).data,
            'stats': {
                'total_orders': len(active_orders),
                'total_spent': float(total_spent.quantize(Decimal('0.01'))),
                'total_bottles': total_bottles,
                'total_ml': float(total_ml.quantize(Decimal('0.01'))),
                'balance_due': float(balance_due.quantize(Decimal('0.01'))),
                'favorite_perfume': favorite_perfume,
            },
        })

    @action(detail=False, methods=['get'])
    def lookup(self, request):
        q = (request.query_params.get('q') or request.query_params.get('phone') or '').strip()
        if not q:
            return Response([])
        qs = FragmanCustomer.objects.filter(
            Q(phone__icontains=q) | Q(name__icontains=q) | Q(vip_card_uid__iexact=q)
        )[:10]
        return Response(FragmanCustomerSerializer(qs, many=True).data)

    @action(detail=False, methods=['get'], url_path='by-card')
    def by_card(self, request):
        uid = (request.query_params.get('uid') or '').strip()
        cust = FragmanCustomer.objects.filter(vip_card_uid__iexact=uid).first()
        if not cust:
            return Response({"detail": "VIP card not linked to any Fragman customer."}, status=status.HTTP_404_NOT_FOUND)
        return Response(FragmanCustomerSerializer(cust).data)

    @action(detail=True, methods=['post'], url_path='recharge-vip')
    def recharge_vip(self, request, pk=None):
        staff_id, staff_name = _staff_meta(request)
        try:
            amt = Decimal(str(request.data.get('amount', '0')))
        except Exception:
            raise ValidationError({"amount": "Invalid amount."})
        if amt <= 0:
            raise ValidationError({"amount": "Recharge amount must be positive."})
        pm = request.data.get('payment_method', 'cash')

        with transaction.atomic():
            cust = FragmanCustomer.objects.select_for_update().get(pk=pk)
            cust.vip_balance = (Decimal(cust.vip_balance or 0) + amt).quantize(Decimal('0.01'))
            cust.save(update_fields=['vip_balance', 'updated_at'])
            FragmanVIPCardTransaction.objects.create(
                customer=cust,
                transaction_type='recharge',
                amount=amt,
                payment_method=pm,
                balance_after=cust.vip_balance,
                reference='RECHARGE',
                staff_name=staff_name,
            )
        return Response(FragmanCustomerSerializer(cust).data)


class FragmanSaleOrderViewSet(viewsets.ModelViewSet):
    """
    Fragman POS Sale Orders, Checkout, Returns/Exchanges, Past-Bill Edits, Due Payments & WhatsApp.
    No past-bill historical inwarding endpoints exist here.
    """
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanSaleOrderSerializer

    def get_queryset(self):
        qs = FragmanSaleOrder.objects.select_related('customer', 'register_shift').prefetch_related('items', 'payments', 'edit_logs').all()
        search = (self.request.query_params.get('search') or '').strip()
        shift_id = self.request.query_params.get('register_shift')
        status_filter = self.request.query_params.get('status')
        payment_method = (self.request.query_params.get('payment_method') or '').strip().lower()
        start_date = (self.request.query_params.get('start_date') or '').strip()
        end_date = (self.request.query_params.get('end_date') or '').strip()
        ordering = (self.request.query_params.get('ordering') or 'desc').strip().lower()
        include_superseded = self.request.query_params.get('include_superseded', 'false').lower() == 'true'
        if not include_superseded:
            qs = qs.filter(is_superseded=False)
        if shift_id:
            qs = qs.filter(register_shift_id=shift_id)
        if status_filter and status_filter != 'all':
            qs = qs.filter(status=status_filter)
        if payment_method and payment_method != 'all':
            qs = qs.filter(payment_method=payment_method)
        if start_date:
            try:
                sd = datetime.strptime(start_date[:10], '%Y-%m-%d').date()
                qs = qs.filter(created_at__gte=timezone.make_aware(datetime.combine(sd, datetime.min.time())))
            except ValueError:
                pass
        if end_date:
            try:
                ed = datetime.strptime(end_date[:10], '%Y-%m-%d').date()
                qs = qs.filter(created_at__lte=timezone.make_aware(datetime.combine(ed, datetime.max.time())))
            except ValueError:
                pass
        if search:
            qs = qs.filter(
                Q(invoice_number__icontains=search)
                | Q(customer_phone__icontains=search)
                | Q(customer_name__icontains=search)
                | Q(items__batch_number_snapshot__icontains=search)
            ).distinct()
        if ordering == 'asc':
            return qs.order_by('created_at', 'id')
        return qs.order_by('-created_at', '-id')

    @action(detail=False, methods=['post'])
    def checkout(self, request):
        staff_id, staff_name = _staff_meta(request)
        data = request.data
        items_payload = data.get('items', [])
        if not items_payload:
            raise ValidationError({"items": "Cart cannot be empty."})

        customer_phone = (data.get('customer_phone') or '').strip()
        customer_name = (data.get('customer_name') or '').strip()
        customer_email = (data.get('customer_email') or '').strip()
        customer_gst = (data.get('customer_gst_number') or '').strip()
        payment_method = (data.get('payment_method') or 'cash').lower()
        discount_amount = Decimal(str(data.get('discount_amount') or '0'))
        vip_discount_amount = Decimal(str(data.get('vip_discount_amount') or '0'))
        vip_card_uid = (data.get('vip_card_uid') or '').strip()
        split_cash = Decimal(str(data.get('split_cash_amount') or '0'))
        split_upi = Decimal(str(data.get('split_upi_amount') or '0'))
        notes = (data.get('notes') or '').strip()

        with transaction.atomic():
            active_shift = FragmanDailyRegisterShift.objects.filter(status=FragmanDailyRegisterShift.STATUS_OPEN).order_by('-opened_at').first()

            customer = None
            if customer_phone:
                customer, _ = FragmanCustomer.objects.get_or_create(
                    phone=customer_phone,
                    defaults={'name': customer_name, 'email': customer_email, 'gst_number': customer_gst},
                )
                updated_fields = []
                if customer_name and not customer.name:
                    customer.name = customer_name
                    updated_fields.append('name')
                if customer_email and not customer.email:
                    customer.email = customer_email
                    updated_fields.append('email')
                if customer_gst and not customer.gst_number:
                    customer.gst_number = customer_gst
                    updated_fields.append('gst_number')
                if updated_fields:
                    customer.save(update_fields=updated_fields)

            today_str = timezone.localtime().strftime('%Y%m%d')
            seq = FragmanSequence.get_next_val(f'seq_FRG_INV_{today_str}')
            invoice_number = f"FRG-INV-{today_str}-{seq:04d}"

            preset_ids = sorted({int(row['preset_id']) for row in items_payload if row.get('preset_id')})
            batch_ids = sorted({int(row['batch_id']) for row in items_payload if row.get('batch_id')})

            presets_map = {
                p.id: p
                for p in FragmanPerfumePreset.objects.prefetch_related('bottle_prices').filter(id__in=preset_ids)
            }
            batches_map = {
                b.id: b
                for b in FragmanProductionBatch.objects.select_for_update().select_related('preset').filter(id__in=batch_ids).order_by('id')
            }

            subtotal = Decimal('0.00')
            line_records = []

            for row in items_payload:
                qty = int(row.get('quantity', 1))
                if qty <= 0:
                    raise ValidationError({"items": "Item quantity must be at least 1."})
                bottle_size_ml = Decimal(str(row.get('bottle_size_ml') or '50')).quantize(Decimal('0.01'))
                if bottle_size_ml <= 0:
                    raise ValidationError({"items": "Bottle size must be greater than 0 ml."})

                bid = row.get('batch_id')
                batch = batches_map.get(int(bid)) if bid else None
                preset = presets_map.get(int(row['preset_id'])) if row.get('preset_id') else (batch.preset if batch else None)
                if not preset:
                    raise ValidationError({"items": "Fragrance preset is required."})

                deduct_ml = (bottle_size_ml * Decimal(qty)).quantize(Decimal('0.001'))

                if not batch:
                    batch = (
                        FragmanProductionBatch.objects
                        .select_for_update()
                        .filter(preset_id=preset.id, status=FragmanProductionBatch.STATUS_ACTIVE, volume_remaining_ml__gte=deduct_ml)
                        .order_by('made_at', 'id')
                        .first()
                    )
                if not batch:
                    raise ValidationError({"detail": f"No active batch with {deduct_ml:g} ml remaining for {preset.name}."})
                if batch.preset_id != preset.id:
                    raise ValidationError({"detail": f"Batch {batch.batch_number} does not belong to {preset.name}."})
                if Decimal(batch.volume_remaining_ml) < deduct_ml:
                    raise ValidationError({"detail": f"Batch {batch.batch_number} only has {Decimal(batch.volume_remaining_ml):g} ml remaining (need {deduct_ml:g} ml)."})

                # Resolve selling price from preset's bottle_prices if not explicitly overridden
                price_cfg = preset.bottle_prices.filter(bottle_size_ml=bottle_size_ml, is_active=True).first()
                default_price = price_cfg.selling_price if price_cfg else Decimal('0.00')
                unit_price = Decimal(str(row.get('unit_selling_price', default_price))).quantize(Decimal('0.01'))
                line_total = (unit_price * Decimal(qty)).quantize(Decimal('0.01'))
                subtotal += line_total

                batch.volume_remaining_ml = (Decimal(batch.volume_remaining_ml) - deduct_ml).quantize(Decimal('0.001'))
                if batch.volume_remaining_ml <= 0:
                    batch.volume_remaining_ml = Decimal('0.000')
                    batch.status = FragmanProductionBatch.STATUS_DEPLETED
                batch.save(update_fields=['volume_remaining_ml', 'status'])

                # Optional empty bottle packaging deduction if configured
                if price_cfg and price_cfg.packaging_material_id:
                    pkg = FragmanRawMaterial.objects.select_for_update().get(id=price_cfg.packaging_material_id)
                    if Decimal(pkg.stock_qty) >= Decimal(qty):
                        pkg.stock_qty = (Decimal(pkg.stock_qty) - Decimal(qty)).quantize(Decimal('0.001'))
                        pkg.save(update_fields=['stock_qty', 'updated_at'])
                        FragmanRawMaterialMovement.objects.create(
                            raw_material=pkg,
                            movement_type='manual_adjustment',
                            quantity_change=-Decimal(qty),
                            balance_after=pkg.stock_qty,
                            unit_cost_snapshot=pkg.cost_per_unit,
                            total_cost_impact=-(Decimal(qty) * Decimal(pkg.cost_per_unit)).quantize(Decimal('0.01')),
                            reference=invoice_number,
                            performed_by_staff_id=staff_id,
                            performed_by_name=staff_name,
                            notes=f"POS bottle packaging for {qty} x {preset.name} {bottle_size_ml:g}ml",
                        )

                unit_cost = (Decimal(batch.cost_per_ml or 0) * bottle_size_ml).quantize(Decimal('0.01'))
                line_records.append(FragmanSaleOrderItem(
                    preset=preset,
                    batch=batch,
                    item_name=f"{preset.name} {float(bottle_size_ml):g}ml",
                    item_uid=preset.uid or preset.code,
                    preset_name_snapshot=preset.name,
                    bottle_size_ml_snapshot=bottle_size_ml,
                    volume_deducted_ml=deduct_ml,
                    batch_number_snapshot=batch.batch_number,
                    batch_made_at_snapshot=batch.made_at,
                    unit_cost_price=unit_cost,
                    unit_selling_price=unit_price,
                    unit_mrp=(price_cfg.mrp if price_cfg and price_cfg.mrp else unit_price),
                    quantity=qty,
                    total_price=line_total,
                    hsn_code_snapshot=preset.hsn_code or '3303',
                    hsn_gst_rate_snapshot=preset.gst_rate,
                ))

            total_amount = max(Decimal('0.00'), subtotal - discount_amount - vip_discount_amount).quantize(Decimal('0.01'))

            cfg = FragmanStoreConfig.get_active_config()
            if cfg.enable_gst:
                gst_rate = Decimal(cfg.gst_rate or 18)
                tax_amount = (total_amount * gst_rate / (Decimal('100') + gst_rate)).quantize(Decimal('0.01'))
            else:
                tax_amount = Decimal('0.00')

            if payment_method == 'partial':
                amount_paid = Decimal(str(data.get('amount_paid') or '0')).quantize(Decimal('0.01'))
                initial_method = (data.get('initial_payment_method') or 'cash').lower()
                balance_due = max(Decimal('0.00'), total_amount - amount_paid)
                order_status = FragmanSaleOrder.STATUS_COMPLETED if balance_due <= 0 else FragmanSaleOrder.STATUS_PARTIAL
            elif payment_method == 'split':
                amount_paid = (split_cash + split_upi).quantize(Decimal('0.01'))
                initial_method = 'split'
                balance_due = max(Decimal('0.00'), total_amount - amount_paid)
                order_status = FragmanSaleOrder.STATUS_COMPLETED if balance_due <= 0 else FragmanSaleOrder.STATUS_PARTIAL
            else:
                amount_paid = total_amount
                initial_method = payment_method
                balance_due = Decimal('0.00')
                order_status = FragmanSaleOrder.STATUS_COMPLETED

            if payment_method == 'vip_card' and customer:
                if Decimal(customer.vip_balance or 0) < total_amount:
                    raise ValidationError({"detail": "Insufficient VIP card balance."})
                customer.vip_balance = (Decimal(customer.vip_balance) - total_amount).quantize(Decimal('0.01'))
                customer.save(update_fields=['vip_balance', 'updated_at'])
                FragmanVIPCardTransaction.objects.create(
                    customer=customer,
                    transaction_type='purchase',
                    amount=total_amount,
                    payment_method='vip_card',
                    balance_after=customer.vip_balance,
                    reference=invoice_number,
                    staff_name=staff_name,
                )

            cash_received = Decimal(str(data.get('cash_received') or amount_paid or '0'))
            change_returned = max(Decimal('0.00'), cash_received - total_amount) if payment_method == 'cash' else Decimal('0.00')

            order = FragmanSaleOrder.objects.create(
                invoice_number=invoice_number,
                cashier_staff_id=staff_id,
                cashier_name=staff_name,
                customer=customer,
                customer_phone=customer_phone,
                customer_name=customer_name,
                customer_email=customer_email,
                customer_gst_number=customer_gst,
                subtotal=subtotal,
                tax_amount=tax_amount,
                discount_amount=discount_amount,
                vip_card_uid=vip_card_uid,
                vip_discount_amount=vip_discount_amount,
                split_cash_amount=split_cash,
                split_upi_amount=split_upi,
                total_amount=total_amount,
                payment_method=payment_method,
                amount_paid=amount_paid,
                balance_due=balance_due,
                initial_payment_method=initial_method,
                is_fully_paid=(balance_due <= 0),
                change_returned=change_returned,
                status=order_status,
                register_shift=active_shift,
                notes=notes,
            )

            for lr in line_records:
                lr.sale_order = order
                lr.save()

            if amount_paid > 0:
                if payment_method == 'split':
                    if split_cash > 0:
                        FragmanOrderPaymentTransaction.objects.create(
                            order=order, amount=split_cash, payment_method='cash',
                            collected_by_staff_id=staff_id, collected_by_name=staff_name,
                        )
                    if split_upi > 0:
                        FragmanOrderPaymentTransaction.objects.create(
                            order=order, amount=split_upi, payment_method='upi',
                            collected_by_staff_id=staff_id, collected_by_name=staff_name,
                        )
                else:
                    FragmanOrderPaymentTransaction.objects.create(
                        order=order, amount=amount_paid, payment_method=initial_method or payment_method,
                        collected_by_staff_id=staff_id, collected_by_name=staff_name,
                    )

        return Response(FragmanSaleOrderSerializer(order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='record-payment')
    def record_payment(self, request, pk=None):
        staff_id, staff_name = _staff_meta(request)
        amt = Decimal(str(request.data.get('amount') or '0')).quantize(Decimal('0.01'))
        if amt <= 0:
            raise ValidationError({"amount": "Payment amount must be greater than 0."})
        pm = (request.data.get('payment_method') or 'cash').lower()
        notes = (request.data.get('notes') or '').strip()

        with transaction.atomic():
            order = FragmanSaleOrder.objects.select_for_update().get(pk=pk)
            if amt > Decimal(order.balance_due):
                raise ValidationError({"amount": f"Amount exceeds remaining due ₹{order.balance_due}."})
            order.amount_paid = (Decimal(order.amount_paid) + amt).quantize(Decimal('0.01'))
            order.balance_due = max(Decimal('0.00'), Decimal(order.total_amount) - order.amount_paid)
            order.is_fully_paid = order.balance_due <= 0
            if order.is_fully_paid and order.status == FragmanSaleOrder.STATUS_PARTIAL:
                order.status = FragmanSaleOrder.STATUS_COMPLETED
            order.save(update_fields=['amount_paid', 'balance_due', 'is_fully_paid', 'status', 'updated_at'])

            FragmanOrderPaymentTransaction.objects.create(
                order=order,
                amount=amt,
                payment_method=pm,
                collected_by_staff_id=staff_id,
                collected_by_name=staff_name,
                notes=notes or 'Due settlement',
            )
        return Response(FragmanSaleOrderSerializer(order).data)

    @action(detail=False, methods=['post'], url_path='process-return')
    def process_return(self, request):
        """Processes bottle returns (restoring exact Batch ID remaining count & Product stock)."""
        staff_id, staff_name = _staff_meta(request)
        orig_invoice = (request.data.get('original_invoice_number') or '').strip()
        return_items = request.data.get('return_items', [])
        refund_method = (request.data.get('refund_method') or 'cash').lower()
        notes = (request.data.get('notes') or '').strip()

        if not return_items:
            raise ValidationError({"return_items": "Select at least one item to return."})

        with transaction.atomic():
            orig_order = FragmanSaleOrder.objects.select_for_update().prefetch_related('items').filter(invoice_number__iexact=orig_invoice).first()
            if not orig_order:
                raise ValidationError({"detail": f"Original invoice '{orig_invoice}' not found."})

            today_str = timezone.localtime().strftime('%Y%m%d')
            seq = FragmanSequence.get_next_val(f'seq_FRG_RET_{today_str}')
            ret_invoice = f"FRG-RET-{today_str}-{seq:04d}"

            orig_items_map = {it.id: it for it in orig_order.items.all()}
            total_refund = Decimal('0.00')
            created_lines = []

            for r in return_items:
                oi = orig_items_map.get(int(r['order_item_id']))
                qty = int(r.get('quantity', 1))
                if not oi or qty <= 0 or (oi.returned_quantity + qty) > oi.quantity:
                    raise ValidationError({"detail": "Invalid return item quantity."})

                oi.returned_quantity += qty
                oi.save(update_fields=['returned_quantity'])

                if oi.batch_id:
                    batch = FragmanProductionBatch.objects.select_for_update().get(id=oi.batch_id)
                    restore_ml = (Decimal(oi.bottle_size_ml_snapshot or 0) * Decimal(qty)).quantize(Decimal('0.001'))
                    batch.volume_remaining_ml = (Decimal(batch.volume_remaining_ml) + restore_ml).quantize(Decimal('0.001'))
                    if batch.status == FragmanProductionBatch.STATUS_DEPLETED and batch.volume_remaining_ml > 0:
                        batch.status = FragmanProductionBatch.STATUS_ACTIVE
                    batch.save(update_fields=['volume_remaining_ml', 'status'])

                line_amt = (Decimal(oi.unit_selling_price) * Decimal(qty)).quantize(Decimal('0.01'))
                total_refund += line_amt
                created_lines.append(FragmanSaleOrderItem(
                    product=oi.product,
                    preset=oi.preset,
                    batch=oi.batch,
                    item_name=oi.item_name,
                    item_uid=oi.item_uid,
                    preset_name_snapshot=oi.preset_name_snapshot,
                    bottle_size_ml_snapshot=oi.bottle_size_ml_snapshot,
                    batch_number_snapshot=oi.batch_number_snapshot,
                    batch_made_at_snapshot=oi.batch_made_at_snapshot,
                    unit_cost_price=oi.unit_cost_price,
                    unit_selling_price=oi.unit_selling_price,
                    unit_mrp=oi.unit_mrp,
                    quantity=qty,
                    is_return=True,
                    original_order_item_id=oi.id,
                    total_price=line_amt,
                ))

            ret_order = FragmanSaleOrder.objects.create(
                invoice_number=ret_invoice,
                cashier_staff_id=staff_id,
                cashier_name=staff_name,
                customer=orig_order.customer,
                customer_phone=orig_order.customer_phone,
                customer_name=orig_order.customer_name,
                subtotal=total_refund,
                total_amount=total_refund,
                return_total_amount=total_refund,
                payment_method=refund_method,
                amount_paid=total_refund,
                balance_due=Decimal('0.00'),
                is_fully_paid=True,
                status=FragmanSaleOrder.STATUS_REFUNDED,
                return_reference=orig_order.invoice_number,
                notes=notes or f"Return against {orig_order.invoice_number}",
            )
            for cl in created_lines:
                cl.sale_order = ret_order
                cl.save()

        return Response(FragmanSaleOrderSerializer(ret_order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='send-whatsapp')
    def send_whatsapp(self, request, pk=None):
        order = self.get_object()
        pdf_file = request.FILES.get('pdf')
        pdf_bytes = pdf_file.read() if pdf_file else None
        ok, data, msg = send_fragman_whatsapp_receipt(order, pdf_bytes=pdf_bytes)
        if not ok:
            return Response({'detail': msg, 'meta': data}, status=status.HTTP_400_BAD_REQUEST)
        return Response({'success': True, 'message': msg, 'meta': data})

    @action(detail=False, methods=['get'], url_path='ledger-summary')
    def ledger_summary(self, request):
        qs = self.get_queryset().filter(is_superseded=False).exclude(status='cancelled')
        gross = qs.exclude(status='refunded').aggregate(t=Sum('total_amount'))['t'] or Decimal('0.00')
        due = qs.aggregate(t=Sum('balance_due'))['t'] or Decimal('0.00')
        return Response({
            'count': qs.count(),
            'gross_sales': float(gross),
            'total_due': float(due),
        })

    @action(detail=False, methods=['get'], url_path='edit-logs')
    def edit_logs(self, request):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can view sale edit audit logs."},
                status=status.HTTP_403_FORBIDDEN,
            )
        logs = FragmanSaleOrderEditLog.objects.select_related('sale_order').all()[:200]
        data = []
        for log in logs:
            row = FragmanSaleOrderEditLogSerializer(log).data
            row['invoice_number'] = log.sale_order.invoice_number if log.sale_order else ''
            row['edited_from_invoice'] = log.sale_order.edited_from_invoice if log.sale_order else ''
            data.append(row)
        return Response(data)

    @action(detail=True, methods=['post'], url_path='edit-bill')
    def edit_past_bill(self, request, pk=None):
        """
        Admin/Owner immutable past-bill edit:
        - Restores ml from original items onto batches, deducts ml for amended items.
        - Marks original bill as superseded (excluded from Accounts & Finance).
        - Creates amended bill at original timestamp so Accounts & Finance updates immediately.
        - Records immutable FragmanSaleOrderEditLog with before/after snapshots.
        """
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can edit past sales."},
                status=status.HTTP_403_FORBIDDEN,
            )
        staff_id, staff_name = _staff_meta(request)
        data = request.data
        reason = (data.get('reason') or '').strip()
        if not reason:
            raise ValidationError({"reason": "An edit reason is required for the audit log."})

        with transaction.atomic():
            orig = (
                FragmanSaleOrder.objects
                .select_for_update()
                .prefetch_related('items')
                .filter(pk=pk)
                .first()
            )
            if not orig:
                raise ValidationError({"detail": "Sale order not found."})
            if orig.is_superseded:
                raise ValidationError({"detail": "This bill has already been superseded by a newer edit."})

            prev_snapshot = {
                'invoice_number': orig.invoice_number,
                'customer_name': orig.customer_name,
                'customer_phone': orig.customer_phone,
                'payment_method': orig.payment_method,
                'subtotal': str(orig.subtotal),
                'discount_amount': str(orig.discount_amount),
                'total_amount': str(orig.total_amount),
                'amount_paid': str(orig.amount_paid),
                'status': orig.status,
                'items': [
                    {
                        'item_name': it.item_name,
                        'preset_id': it.preset_id,
                        'batch_id': it.batch_id,
                        'batch_number': it.batch_number_snapshot,
                        'bottle_size_ml': str(it.bottle_size_ml_snapshot),
                        'quantity': it.quantity,
                        'unit_selling_price': str(it.unit_selling_price),
                        'total_price': str(it.total_price),
                    }
                    for it in orig.items.all()
                ],
            }

            # 1. Restore ml from original items
            for oi in orig.items.all():
                if oi.batch_id and not oi.is_return:
                    b = FragmanProductionBatch.objects.select_for_update().get(id=oi.batch_id)
                    restore_ml = (Decimal(oi.bottle_size_ml_snapshot or 0) * Decimal(oi.quantity or 0)).quantize(Decimal('0.001'))
                    b.volume_remaining_ml = (Decimal(b.volume_remaining_ml) + restore_ml).quantize(Decimal('0.001'))
                    if b.status == FragmanProductionBatch.STATUS_DEPLETED and b.volume_remaining_ml > 0:
                        b.status = FragmanProductionBatch.STATUS_ACTIVE
                    b.save(update_fields=['volume_remaining_ml', 'status'])

            items_payload = data.get('items')
            if not items_payload:
                raise ValidationError({"items": "Amended bill must contain at least one item."})

            requested_status = data.get('status')
            orig_items_list = list(orig.items.all())

            # 2. Build amended lines (skip preset/batch deduction when cancelling a bill)
            new_lines = []
            subtotal = Decimal('0.00')
            for idx, row in enumerate(items_payload):
                qty = int(row.get('quantity', 1))
                if qty <= 0:
                    raise ValidationError({"items": "Item quantity must be at least 1."})
                bottle_size_ml = Decimal(str(row.get('bottle_size_ml') or '50')).quantize(Decimal('0.01'))
                raw_preset_id = row.get('preset_id')
                preset = (
                    FragmanPerfumePreset.objects.filter(id=int(raw_preset_id)).first()
                    if raw_preset_id
                    else None
                )
                orig_item = orig_items_list[idx] if idx < len(orig_items_list) else None

                if requested_status == FragmanSaleOrder.STATUS_CANCELLED or not preset:
                    if not preset and not orig_item and not row.get('item_name'):
                        raise ValidationError({"items": "Please select a valid fragrance preset for each item."})
                    unit_price = Decimal(str(row.get('unit_selling_price', orig_item.unit_selling_price if orig_item else '0'))).quantize(Decimal('0.01'))
                    line_total = (unit_price * Decimal(qty)).quantize(Decimal('0.01'))
                    subtotal += line_total
                    new_lines.append(FragmanSaleOrderItem(
                        preset=preset,
                        batch=(orig_item.batch if orig_item else None),
                        item_name=row.get('item_name') or (orig_item.item_name if orig_item else f"{preset.name} {float(bottle_size_ml):g}ml"),
                        item_uid=(orig_item.item_uid if orig_item else (preset.uid or preset.code if preset else '')),
                        preset_name_snapshot=(orig_item.preset_name_snapshot if orig_item else (preset.name if preset else '')),
                        bottle_size_ml_snapshot=bottle_size_ml,
                        volume_deducted_ml=Decimal('0.000'),
                        batch_number_snapshot=(orig_item.batch_number_snapshot if orig_item else ''),
                        batch_made_at_snapshot=(orig_item.batch_made_at_snapshot if orig_item else None),
                        unit_cost_price=(orig_item.unit_cost_price if orig_item else Decimal('0.00')),
                        unit_selling_price=unit_price,
                        unit_mrp=unit_price,
                        quantity=qty,
                        total_price=line_total,
                        hsn_code_snapshot=(orig_item.hsn_code_snapshot if orig_item else '3303'),
                        hsn_gst_rate_snapshot=(orig_item.hsn_gst_rate_snapshot if orig_item else Decimal('18.00')),
                    ))
                    continue

                preset_id = preset.id
                bid = row.get('batch_id')
                batch = (
                    FragmanProductionBatch.objects.select_for_update().get(id=int(bid))
                    if bid
                    else FragmanProductionBatch.objects.select_for_update()
                    .filter(preset_id=preset_id, status=FragmanProductionBatch.STATUS_ACTIVE)
                    .order_by('made_at', 'id')
                    .first()
                )
                if not batch:
                    raise ValidationError({"detail": f"No active batch found for {preset.name}."})

                deduct_ml = (bottle_size_ml * Decimal(qty)).quantize(Decimal('0.001'))
                if Decimal(batch.volume_remaining_ml) < deduct_ml:
                    raise ValidationError({
                        "detail": f"Batch {batch.batch_number} only has {Decimal(batch.volume_remaining_ml):g} ml available (need {deduct_ml:g} ml)."
                    })

                batch.volume_remaining_ml = (Decimal(batch.volume_remaining_ml) - deduct_ml).quantize(Decimal('0.001'))
                if batch.volume_remaining_ml <= 0:
                    batch.volume_remaining_ml = Decimal('0.000')
                    batch.status = FragmanProductionBatch.STATUS_DEPLETED
                batch.save(update_fields=['volume_remaining_ml', 'status'])

                unit_price = Decimal(str(row.get('unit_selling_price', '0'))).quantize(Decimal('0.01'))
                line_total = (unit_price * Decimal(qty)).quantize(Decimal('0.01'))
                subtotal += line_total
                unit_cost = (Decimal(batch.cost_per_ml or 0) * bottle_size_ml).quantize(Decimal('0.01'))

                new_lines.append(FragmanSaleOrderItem(
                    preset=preset,
                    batch=batch,
                    item_name=f"{preset.name} {float(bottle_size_ml):g}ml",
                    item_uid=preset.uid or preset.code,
                    preset_name_snapshot=preset.name,
                    bottle_size_ml_snapshot=bottle_size_ml,
                    volume_deducted_ml=deduct_ml,
                    batch_number_snapshot=batch.batch_number,
                    batch_made_at_snapshot=batch.made_at,
                    unit_cost_price=unit_cost,
                    unit_selling_price=unit_price,
                    unit_mrp=unit_price,
                    quantity=qty,
                    total_price=line_total,
                    hsn_code_snapshot=preset.hsn_code or '3303',
                    hsn_gst_rate_snapshot=preset.gst_rate,
                ))

            discount_amt = Decimal(str(data.get('discount_amount', orig.discount_amount) or '0')).quantize(Decimal('0.01'))
            total_amount = max(Decimal('0.00'), subtotal - discount_amt).quantize(Decimal('0.01'))
            payment_method = (data.get('payment_method') or orig.payment_method or 'cash').lower()

            cfg = FragmanStoreConfig.get_active_config()
            if cfg.enable_gst and requested_status != FragmanSaleOrder.STATUS_CANCELLED:
                gst_rate = Decimal(cfg.gst_rate or 18)
                tax_amount = (total_amount * gst_rate / (Decimal('100') + gst_rate)).quantize(Decimal('0.01'))
            else:
                tax_amount = Decimal('0.00')

            amount_paid = Decimal(str(data.get('amount_paid', total_amount) or '0')).quantize(Decimal('0.01'))
            if requested_status == FragmanSaleOrder.STATUS_CANCELLED:
                order_status = FragmanSaleOrder.STATUS_CANCELLED
                balance_due = Decimal('0.00')
            else:
                balance_due = max(Decimal('0.00'), total_amount - amount_paid)
                order_status = FragmanSaleOrder.STATUS_COMPLETED if balance_due <= 0 else FragmanSaleOrder.STATUS_PARTIAL

            base_inv = orig.invoice_number.split('-E')[0]
            edit_seq = 1
            candidate_inv = f"{base_inv}-E{edit_seq}"
            while FragmanSaleOrder.objects.filter(invoice_number=candidate_inv).exists():
                edit_seq += 1
                candidate_inv = f"{base_inv}-E{edit_seq}"

            new_order = FragmanSaleOrder.objects.create(
                invoice_number=candidate_inv,
                cashier_staff_id=orig.cashier_staff_id,
                cashier_name=orig.cashier_name,
                customer=orig.customer,
                customer_phone=(data.get('customer_phone') if data.get('customer_phone') is not None else orig.customer_phone),
                customer_name=(data.get('customer_name') if data.get('customer_name') is not None else orig.customer_name),
                customer_email=orig.customer_email,
                customer_gst_number=(data.get('customer_gst_number') if data.get('customer_gst_number') is not None else orig.customer_gst_number),
                subtotal=subtotal,
                tax_amount=tax_amount,
                discount_amount=discount_amt,
                total_amount=total_amount,
                payment_method=payment_method,
                amount_paid=amount_paid,
                balance_due=balance_due,
                initial_payment_method=payment_method,
                is_fully_paid=(balance_due <= 0),
                status=order_status,
                register_shift=orig.register_shift,
                notes=(data.get('notes') if data.get('notes') is not None else orig.notes),
                is_edited_bill=True,
                edited_from=orig,
                edited_from_invoice=orig.invoice_number,
                created_at=orig.created_at,
            )
            for nl in new_lines:
                nl.sale_order = new_order
                nl.save()

            if amount_paid > 0 and order_status != FragmanSaleOrder.STATUS_CANCELLED:
                FragmanOrderPaymentTransaction.objects.create(
                    order=new_order,
                    amount=amount_paid,
                    payment_method=payment_method if payment_method != 'split' else 'cash',
                    collected_by_staff_id=staff_id,
                    collected_by_name=staff_name,
                    notes=f"Amended bill payment ({reason})",
                )

            orig.is_superseded = True
            orig.superseded_by = new_order
            orig.save(update_fields=['is_superseded', 'superseded_by', 'updated_at'])

            new_snapshot = {
                'invoice_number': new_order.invoice_number,
                'customer_name': new_order.customer_name,
                'customer_phone': new_order.customer_phone,
                'payment_method': new_order.payment_method,
                'subtotal': str(new_order.subtotal),
                'discount_amount': str(new_order.discount_amount),
                'total_amount': str(new_order.total_amount),
                'amount_paid': str(new_order.amount_paid),
                'status': new_order.status,
                'items': [
                    {
                        'item_name': nl.item_name,
                        'preset_id': nl.preset_id,
                        'batch_id': nl.batch_id,
                        'batch_number': nl.batch_number_snapshot,
                        'bottle_size_ml': str(nl.bottle_size_ml_snapshot),
                        'quantity': nl.quantity,
                        'unit_selling_price': str(nl.unit_selling_price),
                        'total_price': str(nl.total_price),
                    }
                    for nl in new_lines
                ],
            }

            FragmanSaleOrderEditLog.objects.create(
                sale_order=new_order,
                edited_by_staff_id=staff_id,
                edited_by_name=staff_name,
                reason=reason,
                changes_summary={
                    'old_total': str(orig.total_amount),
                    'new_total': str(new_order.total_amount),
                    'old_status': orig.status,
                    'new_status': new_order.status,
                },
                previous_snapshot=prev_snapshot,
                new_snapshot=new_snapshot,
            )

        return Response(FragmanSaleOrderSerializer(new_order).data, status=status.HTTP_200_OK)

    def destroy(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can delete past sales."},
                status=status.HTTP_403_FORBIDDEN,
            )
        with transaction.atomic():
            order = (
                FragmanSaleOrder.objects
                .select_for_update()
                .prefetch_related('items')
                .filter(pk=kwargs.get('pk'))
                .first()
            )
            if not order:
                return Response({"detail": "Sale order not found."}, status=status.HTTP_404_NOT_FOUND)

            # Restore ml back onto active/existing batches when deleting an active bill
            if not order.is_superseded and order.status != FragmanSaleOrder.STATUS_CANCELLED:
                for oi in order.items.all():
                    if oi.batch_id and not oi.is_return:
                        b = FragmanProductionBatch.objects.select_for_update().filter(id=oi.batch_id).first()
                        if b:
                            restore_ml = (Decimal(oi.bottle_size_ml_snapshot or 0) * Decimal(oi.quantity or 0)).quantize(Decimal('0.001'))
                            b.volume_remaining_ml = (Decimal(b.volume_remaining_ml) + restore_ml).quantize(Decimal('0.001'))
                            if b.status == FragmanProductionBatch.STATUS_DEPLETED and b.volume_remaining_ml > 0:
                                b.status = FragmanProductionBatch.STATUS_ACTIVE
                            b.save(update_fields=['volume_remaining_ml', 'status'])

            FragmanSaleOrder.objects.filter(edited_from=order).update(edited_from=None)
            FragmanSaleOrder.objects.filter(superseded_by=order).update(superseded_by=None)
            record_fragman_audit(
                request,
                module='sale',
                action='delete',
                entity_type='FragmanSaleOrder',
                entity_id=order.id,
                entity_ref=order.invoice_number,
                summary=f"Permanently deleted sale {order.invoice_number} (₹{order.total_amount})",
                before_data={'invoice_number': order.invoice_number, 'total_amount': str(order.total_amount), 'status': order.status, 'customer': order.customer_name or order.customer_phone},
            )
            order.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class FragmanCounterPayoutViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanCounterPayoutSerializer

    def get_queryset(self):
        qs = FragmanCounterPayout.objects.all()
        shift_id = self.request.query_params.get('register_shift')
        if shift_id:
            qs = qs.filter(register_shift_id=shift_id)
        return qs

    def destroy(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can delete counter payouts."},
                status=status.HTTP_403_FORBIDDEN,
            )
        return super().destroy(request, *args, **kwargs)

    def perform_create(self, serializer):
        staff_id, staff_name = _staff_meta(self.request)
        active_shift = FragmanDailyRegisterShift.objects.filter(status=FragmanDailyRegisterShift.STATUS_OPEN).order_by('-opened_at').first()
        serializer.save(
            paid_by_staff_id=staff_id,
            paid_by_name=self.request.data.get('paid_by_name') or staff_name,
            register_shift=active_shift,
        )


class FragmanDailyRegisterShiftViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanDailyRegisterShiftSerializer
    queryset = FragmanDailyRegisterShift.objects.all()

    @action(detail=False, methods=['get'])
    def current(self, request):
        shift = FragmanDailyRegisterShift.objects.filter(status=FragmanDailyRegisterShift.STATUS_OPEN).order_by('-opened_at').first()
        if not shift:
            return Response({'active': False, 'shift': None})
        # Live totals for open shift
        cash_sales = Decimal('0.00')
        for o in shift.orders.filter(is_superseded=False).exclude(status__in=['cancelled', 'refunded']):
            if o.payment_method == 'cash':
                cash_sales += Decimal(o.amount_paid or o.total_amount or 0)
            elif o.payment_method == 'split':
                cash_sales += Decimal(o.split_cash_amount or 0)
            elif o.payment_method == 'partial' and o.initial_payment_method == 'cash':
                cash_sales += Decimal(o.amount_paid or 0)
        cash_payouts = shift.payouts.filter(payment_method='cash').aggregate(t=Sum('amount'))['t'] or Decimal('0.00')
        shift.cash_sales_amount = cash_sales
        shift.cash_payouts_amount = cash_payouts
        shift.expected_cash = (Decimal(shift.opening_cash) + cash_sales - cash_payouts).quantize(Decimal('0.01'))
        data = FragmanDailyRegisterShiftSerializer(shift).data
        return Response({'active': True, 'shift': data})

    @action(detail=False, methods=['post'], url_path='open')
    def open_shift(self, request):
        staff_id, staff_name = _staff_meta(request)
        if FragmanDailyRegisterShift.objects.filter(status=FragmanDailyRegisterShift.STATUS_OPEN).exists():
            raise ValidationError({"detail": "A Fragman register shift is already open."})
        opening_cash = Decimal(str(request.data.get('opening_cash') or '0')).quantize(Decimal('0.01'))
        shift = FragmanDailyRegisterShift.objects.create(
            cashier_staff_id=staff_id,
            cashier_name=request.data.get('cashier_name') or staff_name,
            opening_cash=opening_cash,
            opening_notes=request.data.get('opening_notes') or '',
            expected_cash=opening_cash,
        )
        return Response(FragmanDailyRegisterShiftSerializer(shift).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], url_path='close')
    def close_shift(self, request):
        staff_id, staff_name = _staff_meta(request)
        with transaction.atomic():
            shift = FragmanDailyRegisterShift.objects.select_for_update().filter(status=FragmanDailyRegisterShift.STATUS_OPEN).order_by('-opened_at').first()
            if not shift:
                raise ValidationError({"detail": "No open Fragman register shift found."})
            counted = Decimal(str(request.data.get('closing_cash_counted') or '0')).quantize(Decimal('0.01'))

            cash_sales = Decimal('0.00')
            for o in shift.orders.filter(is_superseded=False).exclude(status__in=['cancelled', 'refunded']):
                if o.payment_method == 'cash':
                    cash_sales += Decimal(o.amount_paid or o.total_amount or 0)
                elif o.payment_method == 'split':
                    cash_sales += Decimal(o.split_cash_amount or 0)
                elif o.payment_method == 'partial' and o.initial_payment_method == 'cash':
                    cash_sales += Decimal(o.amount_paid or 0)
            cash_payouts = shift.payouts.filter(payment_method='cash').aggregate(t=Sum('amount'))['t'] or Decimal('0.00')
            expected = (Decimal(shift.opening_cash) + cash_sales - cash_payouts).quantize(Decimal('0.01'))

            shift.cash_sales_amount = cash_sales
            shift.cash_payouts_amount = cash_payouts
            shift.expected_cash = expected
            shift.closing_cash_counted = counted
            shift.cash_difference = (counted - expected).quantize(Decimal('0.01'))
            shift.closing_notes = request.data.get('closing_notes') or ''
            shift.closed_by_staff_id = staff_id
            shift.closed_by_name = staff_name
            shift.closed_at = timezone.now()
            shift.status = FragmanDailyRegisterShift.STATUS_CLOSED
            shift.save()
        return Response(FragmanDailyRegisterShiftSerializer(shift).data)

    @action(detail=True, methods=['post'])
    def settle(self, request, pk=None):
        _, staff_name = _staff_meta(request)
        shift = self.get_object()
        shift.is_discrepancy_settled = True
        shift.settled_at = timezone.now()
        shift.settled_by_name = staff_name
        shift.settlement_action = request.data.get('settlement_action', 'reconciled')
        shift.settlement_notes = request.data.get('settlement_notes', '')
        shift.save()
        return Response(FragmanDailyRegisterShiftSerializer(shift).data)


class FragmanOperatingExpenseViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanOperatingExpenseSerializer

    def get_queryset(self):
        qs = FragmanOperatingExpense.objects.all()
        start_date = self.request.query_params.get('start_date')
        end_date = self.request.query_params.get('end_date')
        if start_date:
            qs = qs.filter(expense_date__gte=start_date[:10])
        if end_date:
            qs = qs.filter(expense_date__lte=end_date[:10])
        return qs

    def perform_create(self, serializer):
        staff_id, staff_name = _staff_meta(self.request)
        serializer.save(recorded_by_staff_id=staff_id, recorded_by_name=staff_name)


class FragmanOwnerExpenseRecordViewSet(viewsets.ModelViewSet):
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanOwnerExpenseRecordSerializer
    queryset = FragmanOwnerExpenseRecord.objects.prefetch_related('attachments').all()

    def perform_create(self, serializer):
        _, staff_name = _staff_meta(self.request)
        instance = serializer.save(recorded_by_name=staff_name)
        for f in self.request.FILES.getlist('attachments'):
            FragmanExpenseAttachment.objects.create(owner_expense=instance, file=f, file_name=f.name)

    @action(detail=True, methods=['post'], url_path='mark-paid')
    def mark_paid(self, request, pk=None):
        rec = self.get_object()
        rec.payment_status = 'paid'
        rec.paid_at = timezone.now()
        rec.save(update_fields=['payment_status', 'paid_at', 'updated_at'])
        return Response(FragmanOwnerExpenseRecordSerializer(rec).data)

    def destroy(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can delete owner expense records."},
                status=status.HTTP_403_FORBIDDEN,
            )
        return super().destroy(request, *args, **kwargs)


class FragmanFinancialAnalysisView(APIView):
    permission_classes = [HasFragmanAccess]

    def get(self, request):
        year = request.query_params.get('year')
        month = request.query_params.get('month')
        start_date = request.query_params.get('start_date')
        end_date = request.query_params.get('end_date')
        is_all_time = request.query_params.get('all_time', 'false').lower() == 'true'
        data = compute_fragman_financial_analysis(
            year=year,
            month=month,
            start_date=start_date,
            end_date=end_date,
            is_all_time=is_all_time,
        )
        return Response(data)


class FragmanProductAnalyticsView(APIView):
    permission_classes = [HasFragmanAccess]

    def get(self, request):
        product_id = request.query_params.get('product_id')
        preset_id = request.query_params.get('preset_id')
        start_date = request.query_params.get('start_date')
        end_date = request.query_params.get('end_date')
        is_all_time = request.query_params.get('all_time', 'false').lower() == 'true'
        data = compute_fragman_product_analytics(
            product_id=product_id,
            preset_id=preset_id,
            start_date=start_date,
            end_date=end_date,
            is_all_time=is_all_time,
        )
        return Response(data)


class FragmanAuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    """Admin/Owner-only unified chronological audit log for all Fragman operations."""
    permission_classes = [HasFragmanAccess]
    serializer_class = FragmanAuditLogSerializer

    def list(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can view Fragman audit logs."},
                status=status.HTTP_403_FORBIDDEN,
            )
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        staff = getattr(request, 'staff_member', None)
        if not is_fragman_strict_admin(staff):
            return Response(
                {"detail": "Only Admin or Owner accounts can view Fragman audit logs."},
                status=status.HTTP_403_FORBIDDEN,
            )
        return super().retrieve(request, *args, **kwargs)

    def get_queryset(self):
        qs = FragmanAuditLog.objects.all()
        module = (self.request.query_params.get('module') or '').strip()
        action_param = (self.request.query_params.get('action') or '').strip()
        staff_q = (self.request.query_params.get('staff') or '').strip()
        start_date = (self.request.query_params.get('start_date') or '').strip()
        end_date = (self.request.query_params.get('end_date') or '').strip()
        search = (self.request.query_params.get('search') or '').strip()

        if module and module != 'all':
            qs = qs.filter(module=module)
        if action_param and action_param != 'all':
            qs = qs.filter(action=action_param)
        if staff_q:
            qs = qs.filter(performed_by_name__icontains=staff_q)
        if start_date:
            try:
                sd = datetime.strptime(start_date[:10], '%Y-%m-%d').date()
                qs = qs.filter(created_at__gte=timezone.make_aware(datetime.combine(sd, datetime.min.time())))
            except ValueError:
                pass
        if end_date:
            try:
                ed = datetime.strptime(end_date[:10], '%Y-%m-%d').date()
                qs = qs.filter(created_at__lte=timezone.make_aware(datetime.combine(ed, datetime.max.time())))
            except ValueError:
                pass
        if search:
            qs = qs.filter(
                Q(entity_ref__icontains=search)
                | Q(summary__icontains=search)
                | Q(reason__icontains=search)
                | Q(performed_by_name__icontains=search)
            )
        return qs[:300]
