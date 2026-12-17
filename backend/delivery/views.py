import json
import logging

from django.db import transaction
from django.db.models import Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from delivery.models import (
    DeliveryAuditLog,
    DeliveryShipment,
    PickupWarehouse,
)
from delivery.permissions import CanManageDelivery
from delivery.serializers import (
    DeliveryShipmentDetailSerializer,
    PickupWarehouseSerializer,
)
from delivery.services import (
    DeliveryProviderError,
    approve_and_book_shipment,
    build_delivery_receipt_context,
    check_shipment_courier_rates,
    generate_4x6_receipt_pdf,
    generate_awb_barcode_image,
    generate_shipment_manifest,
    initialize_shipment_for_order,
    load_delivery_settings,
    process_nimbuspost_webhook,
    reject_or_cancel_shipment,
    retry_failed_booking,
    sync_shipment_tracking,
)
from delivery.services.booking_service import verify_nimbuspost_webhook_signature
from staff.permissions import IsManagerOrOwner
from website.models import WebsiteOrder

logger = logging.getLogger(__name__)


def _client_ip(request) -> str:
    xff = request.META.get('HTTP_X_FORWARDED_FOR', '')
    if xff:
        return xff.split(',')[0].strip()[:64]
    return (request.META.get('REMOTE_ADDR') or '')[:64]


def _ensure_shipments_backfilled():
    """Ensures any legacy WebsiteOrders without a DeliveryShipment row receive one cleanly."""
    missing_orders = WebsiteOrder.objects.filter(delivery_shipment__isnull=True).order_by('id')[:50]
    for order in missing_orders:
        try:
            initialize_shipment_for_order(order)
        except Exception as exc:
            logger.warning(f"Failed backfilling shipment for order {order.order_number}: {exc}")


class DeliveryPagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = 'page_size'
    max_page_size = 100


class DeliveryStatsView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request):
        _ensure_shipments_backfilled()
        cfg = load_delivery_settings()
        qs = DeliveryShipment.objects.all()
        return Response({
            'provider_mode': cfg['provider_mode'],
            'nimbuspost_configured': bool(cfg.get('api_key') or (cfg.get('api_email') and cfg.get('api_password'))),
            'total_shipments': qs.count(),
            'pending_approval': qs.filter(approval_status=DeliveryShipment.APPROVAL_PENDING).count(),
            'approved_total': qs.filter(approval_status=DeliveryShipment.APPROVAL_APPROVED).count(),
            'booking_failed': qs.filter(delivery_status=DeliveryShipment.STATUS_BOOKING_FAILED).count(),
            'booked_ready': qs.filter(
                delivery_status__in=[
                    DeliveryShipment.STATUS_BOOKED,
                    DeliveryShipment.STATUS_MANIFESTED,
                    DeliveryShipment.STATUS_PICKUP_SCHEDULED,
                ]
            ).count(),
            'in_transit': qs.filter(
                delivery_status__in=[
                    DeliveryShipment.STATUS_PICKED_UP,
                    DeliveryShipment.STATUS_IN_TRANSIT,
                    DeliveryShipment.STATUS_OUT_FOR_DELIVERY,
                    DeliveryShipment.STATUS_NDR,
                ]
            ).count(),
            'delivered': qs.filter(delivery_status=DeliveryShipment.STATUS_DELIVERED).count(),
            'cancelled_or_rto': qs.filter(
                delivery_status__in=[
                    DeliveryShipment.STATUS_CANCELLED,
                    DeliveryShipment.STATUS_RTO_INITIATED,
                    DeliveryShipment.STATUS_RTO_DELIVERED,
                ]
            ).count(),
        })


class DeliveryShipmentListView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request):
        _ensure_shipments_backfilled()
        qs = (
            DeliveryShipment.objects
            .select_related('website_order', 'website_order__customer', 'warehouse', 'warehouse__store', 'approved_by')
            .prefetch_related('website_order__items', 'tracking_events', 'audit_logs')
            .order_by('-created_at')
        )

        approval_status = request.query_params.get('approval_status')
        if approval_status:
            qs = qs.filter(approval_status__iexact=approval_status.strip())

        delivery_status = request.query_params.get('delivery_status')
        if delivery_status:
            qs = qs.filter(delivery_status__iexact=delivery_status.strip())

        search = (request.query_params.get('search') or '').strip()
        if search:
            qs = qs.filter(
                Q(website_order__order_number__icontains=search)
                | Q(website_order__tracking_id__icontains=search)
                | Q(awb_number__icontains=search)
                | Q(receipt_number__icontains=search)
                | Q(website_order__customer__mobile__icontains=search)
                | Q(website_order__customer__name__icontains=search)
            )

        paginator = DeliveryPagination()
        page = paginator.paginate_queryset(qs, request)
        serializer = DeliveryShipmentDetailSerializer(page, many=True)
        return paginator.get_paginated_response(serializer.data)


class DeliveryShipmentDetailView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request, shipment_id):
        shipment = get_object_or_404(
            DeliveryShipment.objects.select_related(
                'website_order',
                'website_order__customer',
                'warehouse',
                'warehouse__store',
                'approved_by',
            ).prefetch_related('website_order__items', 'tracking_events', 'audit_logs'),
            pk=shipment_id,
        )
        return Response(DeliveryShipmentDetailSerializer(shipment).data)


class DeliveryCheckRatesView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        try:
            result = check_shipment_courier_rates(
                shipment_id=shipment_id,
                overrides=request.data if isinstance(request.data, dict) else {},
                staff_member=request.staff_member,
                ip_address=_client_ip(request),
            )
            return Response(result)
        except DeliveryProviderError as exc:
            return Response({'detail': exc.message, 'code': exc.code}, status=exc.status_code)


class DeliveryApproveBookView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        try:
            shipment = approve_and_book_shipment(
                shipment_id=shipment_id,
                staff_member=request.staff_member,
                overrides=request.data if isinstance(request.data, dict) else {},
                ip_address=_client_ip(request),
            )
            return Response({
                'message': f"Order #{shipment.website_order.order_number} approved and booked (AWB: {shipment.awb_number}).",
                'shipment': DeliveryShipmentDetailSerializer(shipment).data,
            })
        except DRFValidationError as exc:
            detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
            return Response({'detail': str(detail)}, status=status.HTTP_409_CONFLICT)
        except DeliveryProviderError as exc:
            shipment = DeliveryShipment.objects.select_related('website_order', 'warehouse').get(pk=shipment_id)
            return Response(
                {
                    'detail': exc.message,
                    'code': exc.code,
                    'shipment': DeliveryShipmentDetailSerializer(shipment).data,
                },
                status=exc.status_code,
            )


class DeliveryRetryBookingView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        try:
            shipment = retry_failed_booking(
                shipment_id=shipment_id,
                staff_member=request.staff_member,
                overrides=request.data if isinstance(request.data, dict) else {},
                ip_address=_client_ip(request),
            )
            return Response({
                'message': f"Booking retry succeeded (AWB: {shipment.awb_number}).",
                'shipment': DeliveryShipmentDetailSerializer(shipment).data,
            })
        except DRFValidationError as exc:
            detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
            return Response({'detail': str(detail)}, status=status.HTTP_409_CONFLICT)
        except DeliveryProviderError as exc:
            shipment = DeliveryShipment.objects.select_related('website_order', 'warehouse').get(pk=shipment_id)
            return Response(
                {
                    'detail': exc.message,
                    'code': exc.code,
                    'shipment': DeliveryShipmentDetailSerializer(shipment).data,
                },
                status=exc.status_code,
            )


class DeliveryRejectCancelView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        reason = str(request.data.get('reason', '')).strip()
        try:
            shipment = reject_or_cancel_shipment(
                shipment_id=shipment_id,
                staff_member=request.staff_member,
                reason=reason,
                ip_address=_client_ip(request),
            )
            return Response({
                'message': f"Order #{shipment.website_order.order_number} cancelled.",
                'shipment': DeliveryShipmentDetailSerializer(shipment).data,
            })
        except DRFValidationError as exc:
            detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
            return Response({'detail': str(detail)}, status=status.HTTP_409_CONFLICT)
        except DeliveryProviderError as exc:
            return Response({'detail': exc.message, 'code': exc.code}, status=exc.status_code)


class DeliveryManifestView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        try:
            shipment = generate_shipment_manifest(
                shipment_id=shipment_id,
                staff_member=request.staff_member,
                ip_address=_client_ip(request),
            )
            return Response({
                'message': f"Manifest generated for AWB {shipment.awb_number}.",
                'shipment': DeliveryShipmentDetailSerializer(shipment).data,
            })
        except DRFValidationError as exc:
            detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
            return Response({'detail': str(detail)}, status=status.HTTP_409_CONFLICT)
        except DeliveryProviderError as exc:
            return Response({'detail': exc.message, 'code': exc.code}, status=exc.status_code)


class DeliverySyncTrackingView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        get_object_or_404(DeliveryShipment, pk=shipment_id)
        try:
            shipment = sync_shipment_tracking(shipment_id=shipment_id)
            return Response({
                'message': 'Tracking synchronized.',
                'shipment': DeliveryShipmentDetailSerializer(shipment).data,
            })
        except DRFValidationError as exc:
            detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
            return Response({'detail': str(detail)}, status=status.HTTP_409_CONFLICT)
        except DeliveryProviderError as exc:
            return Response({'detail': exc.message, 'code': exc.code}, status=exc.status_code)


def _get_approved_printable_shipment(shipment_id: int) -> DeliveryShipment:
    shipment = get_object_or_404(
        DeliveryShipment.objects.select_related(
            'website_order',
            'website_order__customer',
            'warehouse',
            'warehouse__store',
            'approved_by',
        ).prefetch_related('website_order__items', 'website_order__items__item', 'website_order__items__item__hsn_code'),
        pk=shipment_id,
    )
    if not shipment.can_print_receipt:
        raise DRFValidationError(
            "Delivery receipt cannot be generated or printed until an employee approves and books the shipment."
        )
    return shipment


class DeliveryReceiptDataView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request, shipment_id):
        try:
            shipment = _get_approved_printable_shipment(shipment_id)
        except DRFValidationError as exc:
            return Response({'detail': str(exc.detail[0] if isinstance(exc.detail, list) else exc.detail)}, status=status.HTTP_409_CONFLICT)
        return Response(build_delivery_receipt_context(shipment))


class DeliveryReceiptPdfView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request, shipment_id):
        try:
            shipment = _get_approved_printable_shipment(shipment_id)
        except DRFValidationError as exc:
            return Response({'detail': str(exc.detail[0] if isinstance(exc.detail, list) else exc.detail)}, status=status.HTTP_409_CONFLICT)

        pdf_buf = generate_4x6_receipt_pdf(shipment)
        filename = f"Delivery_Receipt_4x6_{shipment.receipt_number or shipment.website_order.order_number}.pdf"
        response = HttpResponse(pdf_buf.getvalue(), content_type='application/pdf')
        disposition = 'attachment' if request.query_params.get('download') in ('1', 'true') else 'inline'
        response['Content-Disposition'] = f'{disposition}; filename="{filename}"'
        return response


class DeliveryAwbBarcodeView(APIView):
    permission_classes = [CanManageDelivery]

    def get(self, request, shipment_id):
        try:
            shipment = _get_approved_printable_shipment(shipment_id)
        except DRFValidationError as exc:
            return Response({'detail': str(exc.detail[0] if isinstance(exc.detail, list) else exc.detail)}, status=status.HTTP_409_CONFLICT)

        png_buf = generate_awb_barcode_image(shipment.awb_number)
        response = HttpResponse(png_buf.getvalue(), content_type='image/png')
        response['Content-Disposition'] = f'inline; filename="awb_{shipment.awb_number}.png"'
        return response


class DeliveryMarkPrintedView(APIView):
    permission_classes = [CanManageDelivery]

    def post(self, request, shipment_id):
        try:
            _get_approved_printable_shipment(shipment_id)
        except DRFValidationError as exc:
            return Response({'detail': str(exc.detail[0] if isinstance(exc.detail, list) else exc.detail)}, status=status.HTTP_409_CONFLICT)

        now = timezone.now()
        with transaction.atomic():
            locked = DeliveryShipment.objects.select_for_update().get(pk=shipment_id)
            locked.receipt_printed_count = (locked.receipt_printed_count or 0) + 1
            if not locked.first_printed_at:
                locked.first_printed_at = now
            locked.last_printed_at = now
            locked.last_printed_by = request.staff_member
            locked.save(update_fields=['receipt_printed_count', 'first_printed_at', 'last_printed_at', 'last_printed_by', 'updated_at'])

            DeliveryAuditLog.record(
                shipment=locked,
                action='receipt_printed',
                actor=request.staff_member,
                ip_address=_client_ip(request),
                notes=f"4x6 store delivery receipt printed (count={locked.receipt_printed_count}).",
                metadata={
                    'receipt_number': locked.receipt_number,
                    'awb_number': locked.awb_number,
                    'print_count': locked.receipt_printed_count,
                },
            )

        return Response({
            'receipt_printed_count': locked.receipt_printed_count,
            'last_printed_at': locked.last_printed_at.isoformat() if locked.last_printed_at else None,
        })


class PickupWarehouseListUpdateView(APIView):
    def get_permissions(self):
        if self.request.method in ('PATCH', 'PUT', 'POST'):
            return [IsManagerOrOwner()]
        return [CanManageDelivery()]

    def get(self, request):
        PickupWarehouse.get_default_hub()
        warehouses = PickupWarehouse.objects.select_related('store').all()
        return Response(PickupWarehouseSerializer(warehouses, many=True).data)

    def patch(self, request):
        wh_id = request.data.get('id')
        if wh_id:
            wh = get_object_or_404(PickupWarehouse, pk=wh_id)
        else:
            wh = PickupWarehouse.get_default_hub()
        serializer = PickupWarehouseSerializer(wh, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class NimbusPostWebhookView(APIView):
    """
    Receives real-time courier status updates (Picked Up, In Transit, Out for Delivery, Delivered, NDR, RTO).
    Verifies HMAC-SHA256 signature against raw request body when NIMBUSPOST_WEBHOOK_SECRET is configured.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        raw_body = request.body or b''
        if not verify_nimbuspost_webhook_signature(raw_body, request.headers):
            return Response({'detail': 'Invalid webhook signature.'}, status=status.HTTP_401_UNAUTHORIZED)

        try:
            payload = json.loads(raw_body.decode('utf-8')) if raw_body else (request.data if isinstance(request.data, dict) else {})
        except Exception:
            return Response({'detail': 'Malformed JSON payload.'}, status=status.HTTP_400_BAD_REQUEST)

        result = process_nimbuspost_webhook(payload)
        return Response({'status': 'ok', **result}, status=status.HTTP_200_OK)
