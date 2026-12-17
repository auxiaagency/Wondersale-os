import hashlib
import hmac
import json
import os
from decimal import Decimal
from unittest.mock import MagicMock, patch

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from delivery.models import (
    DeliveryAuditLog,
    DeliveryShipment,
    DeliveryTrackingEvent,
    NimbusAuthToken,
    PickupWarehouse,
)
from inventory.models import HsnCode, Item, StockMovement, Store
from staff.models import StaffMember, StaffRole
from website.models import WebsiteOrder


class DeliverySystemTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(
            name="Bhopal Plaza",
            address="3rd Floor, Hamidiya Road",
            city="Bhopal",
            state="Madhya Pradesh",
            pincode="462001",
            phone="9755004996",
            gst_number="23ANGPK5446D2Z8",
        )
        self.hsn = HsnCode.objects.create(code="7323", description="Cookware", gst_rate=Decimal("12.00"))
        self.item = Item.objects.create(
            store=self.store,
            name="Stainless Pressure Cooker 5L",
            uid="COOKER-5L",
            cost_price=Decimal("900.00"),
            selling_price=Decimal("1499.00"),
            mrp=Decimal("1999.00"),
            quantity=10,
            weight=Decimal("850.00"),
            length=Decimal("28.00"),
            width=Decimal("22.00"),
            height=Decimal("18.00"),
            hsn_code=self.hsn,
            is_listed_on_website=True,
        )

        # Roles & Staff
        self.cashier_role = StaffRole.objects.create(
            name="Counter Cashier",
            allowed_modules=["billing", "inventory"],
            can_access_billing=True,
            can_access_inventory=True,
        )
        self.cashier = StaffMember(staff_id="CASH01", name="Regular Cashier", role=self.cashier_role, store=self.store)
        self.cashier.set_password("CashierPass123!")
        self.cashier.save()

        self.web_role = StaffRole.objects.create(
            name="Dispatch Staff",
            allowed_modules=["website", "inventory"],
            can_access_inventory=True,
        )
        self.dispatcher = StaffMember(staff_id="DISP01", name="Aman Verma", role=self.web_role, store=self.store)
        self.dispatcher.set_password("DispatchPass123!")
        self.dispatcher.save()

        self.auth_headers = {
            'HTTP_X_STAFF_ID': self.dispatcher.staff_id,
            'HTTP_X_SESSION_TOKEN': self.dispatcher.session_token,
        }
        self.cashier_headers = {
            'HTTP_X_STAFF_ID': self.cashier.staff_id,
            'HTTP_X_SESSION_TOKEN': self.cashier.session_token,
        }

    def _place_test_order(self, payment_method='COD'):
        payload = {
            'mobile': '9826012345',
            'customer_name': 'Rohit Sharma',
            'delivery_address': {
                'fullName': 'Rohit Sharma',
                'mobile': '9826012345',
                'line1': 'Plot 14, Arera Colony',
                'landmark': 'Aura Mall',
                'city': 'Bhopal',
                'state': 'Madhya Pradesh',
                'pincode': '462016',
            },
            'items': [{'item_id': self.item.id, 'quantity': 2}],
            'payment_method': payment_method,
        }
        res = self.client.post('/api/website/orders/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        return res.data

    def test_order_does_not_auto_book_and_shows_processing_until_approved(self):
        with patch('delivery.services.nimbuspost_client.requests.request') as mock_req, \
             patch('delivery.services.nimbuspost_client.requests.post') as mock_post:
            order_res = self._place_test_order()
            # Zero external NimbusPost calls allowed on checkout
            mock_req.assert_not_called()
            mock_post.assert_not_called()

        tracking_id = order_res['tracking_id']
        order = WebsiteOrder.objects.get(tracking_id=tracking_id)
        shipment = order.delivery_shipment

        self.assertEqual(shipment.approval_status, DeliveryShipment.APPROVAL_PENDING)
        self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_AWAITING_APPROVAL)
        self.assertEqual(shipment.awb_number, '')
        self.assertFalse(shipment.can_print_receipt)

        # Stock reserved on placement
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 8)
        self.assertTrue(order.stock_deducted)

        # Customer tracking strictly shows PROCESSING & masks AWB/courier
        track_res = self.client.get(f'/api/website/orders/track/{tracking_id}/')
        self.assertEqual(track_res.status_code, status.HTTP_200_OK)
        self.assertEqual(track_res.data['status'], 'PROCESSING')
        self.assertEqual(track_res.data['customer_status'], 'PROCESSING')
        self.assertEqual(track_res.data['customer_status_label'], 'Processing')
        self.assertFalse(track_res.data['is_approved'])
        self.assertIsNone(track_res.data['awb_number'])
        self.assertIsNone(track_res.data['courier_name'])

        # 4x6 delivery receipt & barcode blocked prior to approval
        pdf_res = self.client.get(f'/api/delivery/shipments/{shipment.id}/receipt-pdf/', **self.auth_headers)
        self.assertEqual(pdf_res.status_code, status.HTTP_409_CONFLICT)

    def test_rbac_blocks_unauthorized_and_cashier_roles(self):
        order_res = self._place_test_order()
        order = WebsiteOrder.objects.get(tracking_id=order_res['tracking_id'])
        shipment = order.delivery_shipment

        # Unauthenticated rejected
        res_unauth = self.client.post(f'/api/delivery/shipments/{shipment.id}/approve/', {}, format='json')
        self.assertEqual(res_unauth.status_code, status.HTTP_403_FORBIDDEN)

        # Cashier without website module permission rejected
        res_cashier = self.client.post(
            f'/api/delivery/shipments/{shipment.id}/approve/',
            {},
            format='json',
            **self.cashier_headers,
        )
        self.assertEqual(res_cashier.status_code, status.HTTP_403_FORBIDDEN)

    def test_employee_approval_booking_and_4x6_receipt_print_and_double_book_guard(self):
        order_res = self._place_test_order(payment_method='COD')
        tracking_id = order_res['tracking_id']
        order = WebsiteOrder.objects.get(tracking_id=tracking_id)
        shipment = order.delivery_shipment

        # Check mock serviceability rates
        rates_res = self.client.post(
            f'/api/delivery/shipments/{shipment.id}/check-rates/',
            {'package_weight_grams': 1800, 'package_length_cm': 30, 'package_breadth_cm': 24, 'package_height_cm': 20},
            format='json',
            **self.auth_headers,
        )
        self.assertEqual(rates_res.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(rates_res.data['couriers']), 1)

        # Approve & book (in mock mode)
        approve_res = self.client.post(
            f'/api/delivery/shipments/{shipment.id}/approve/',
            {
                'package_weight_grams': 1800,
                'package_length_cm': 30,
                'package_breadth_cm': 24,
                'package_height_cm': 20,
                'courier_id': rates_res.data['couriers'][0]['courier_id'],
                'courier_name': rates_res.data['couriers'][0]['courier_name'],
            },
            format='json',
            **self.auth_headers,
        )
        self.assertEqual(approve_res.status_code, status.HTTP_200_OK)
        shipment.refresh_from_db()
        order.refresh_from_db()

        self.assertEqual(shipment.approval_status, DeliveryShipment.APPROVAL_APPROVED)
        self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_BOOKED)
        self.assertEqual(shipment.approved_by_id, self.dispatcher.id)
        self.assertTrue(shipment.awb_number.startswith('NP'))
        self.assertTrue(shipment.receipt_number.startswith('DLV-'))
        self.assertTrue(shipment.can_print_receipt)
        self.assertEqual(order.status, 'CONFIRMED')

        # Double-approval / double-booking prevented
        dup_res = self.client.post(
            f'/api/delivery/shipments/{shipment.id}/approve/',
            {},
            format='json',
            **self.auth_headers,
        )
        self.assertEqual(dup_res.status_code, status.HTTP_409_CONFLICT)

        # Customer tracking now shows approved status + AWB
        track_res = self.client.get(f'/api/website/orders/track/{tracking_id}/')
        self.assertEqual(track_res.status_code, status.HTTP_200_OK)
        self.assertTrue(track_res.data['is_approved'])
        self.assertEqual(track_res.data['status'], 'CONFIRMED')
        self.assertEqual(track_res.data['awb_number'], shipment.awb_number)

        # 4x6 Receipt data, AWB barcode, PDF, and print counter
        rdata_res = self.client.get(f'/api/delivery/shipments/{shipment.id}/receipt-data/', **self.auth_headers)
        self.assertEqual(rdata_res.status_code, status.HTTP_200_OK)
        self.assertEqual(rdata_res.data['consignee']['name'], 'Rohit Sharma')
        self.assertEqual(rdata_res.data['consignee']['pincode'], '462016')
        self.assertEqual(rdata_res.data['store']['gst_number'], '23ANGPK5446D2Z8')
        self.assertEqual(rdata_res.data['payment_type'], 'COD')
        self.assertGreater(rdata_res.data['cod_amount'], 0)
        self.assertTrue(rdata_res.data['awb_barcode_data_uri'].startswith('data:image/png;base64,'))

        bar_res = self.client.get(f'/api/delivery/shipments/{shipment.id}/awb-barcode/', **self.auth_headers)
        self.assertEqual(bar_res.status_code, status.HTTP_200_OK)
        self.assertEqual(bar_res['Content-Type'], 'image/png')

        pdf_res = self.client.get(f'/api/delivery/shipments/{shipment.id}/receipt-pdf/', **self.auth_headers)
        self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
        self.assertEqual(pdf_res['Content-Type'], 'application/pdf')
        self.assertTrue(pdf_res.content.startswith(b'%PDF'))

        mark_res = self.client.post(f'/api/delivery/shipments/{shipment.id}/mark-printed/', {}, format='json', **self.auth_headers)
        self.assertEqual(mark_res.status_code, status.HTTP_200_OK)
        self.assertEqual(mark_res.data['receipt_printed_count'], 1)

        # Verify DeliveryAuditLog append-only immutability
        audit_entry = DeliveryAuditLog.objects.filter(shipment=shipment, action='receipt_printed').first()
        self.assertIsNotNone(audit_entry)
        with self.assertRaises(PermissionError):
            audit_entry.notes = "tampered"
            audit_entry.save()
        with self.assertRaises(PermissionError):
            audit_entry.delete()

    def test_nimbuspost_live_adapter_failure_keeps_customer_processing_and_allows_retry(self):
        order_res = self._place_test_order(payment_method='ONLINE')
        tracking_id = order_res['tracking_id']
        order = WebsiteOrder.objects.get(tracking_id=tracking_id)
        shipment = order.delivery_shipment

        login_resp = MagicMock()
        login_resp.status_code = 200
        login_resp.json.return_value = {'status': True, 'data': 'jwt_nimbus_token_123'}

        fail_ship_resp = MagicMock()
        fail_ship_resp.status_code = 400
        fail_ship_resp.json.return_value = {'status': False, 'message': 'Insufficient wallet balance'}

        ok_ship_resp = MagicMock()
        ok_ship_resp.status_code = 200
        ok_ship_resp.json.return_value = {
            'status': True,
            'data': {
                'order_id': 'NM-1001',
                'shipment_id': 'SHP-2002',
                'awb_number': 'DELHV99887766',
                'courier_id': '14',
                'courier_name': 'Delhivery Surface',
                'routing_code': 'BPL/462',
                'label': 'https://cdn.nimbuspost.com/label/DELHV99887766.pdf',
                'edd': '2026-12-16',
            },
        }

        with patch.dict(os.environ, {
            'DELIVERY_PROVIDER_MODE': 'nimbuspost',
            'NIMBUSPOST_API_EMAIL': 'ops@wonder.sale',
            'NIMBUSPOST_API_PASSWORD': 'secret',
            'NIMBUSPOST_WEBHOOK_SECRET': 'wh_secret_123',
        }):
            # 1. First booking attempt fails -> status BOOKING_FAILED, customer still sees PROCESSING
            with patch('delivery.services.nimbuspost_client.requests.post', return_value=login_resp), \
                 patch('delivery.services.nimbuspost_client.requests.request', return_value=fail_ship_resp):
                fail_res = self.client.post(
                    f'/api/delivery/shipments/{shipment.id}/approve/',
                    {},
                    format='json',
                    **self.auth_headers,
                )
            self.assertEqual(fail_res.status_code, status.HTTP_502_BAD_GATEWAY)
            shipment.refresh_from_db()
            self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_BOOKING_FAILED)
            self.assertIn('Insufficient wallet balance', shipment.last_error)

            track_during_fail = self.client.get(f'/api/website/orders/track/{tracking_id}/')
            self.assertEqual(track_during_fail.data['status'], 'PROCESSING')
            self.assertFalse(track_during_fail.data['is_approved'])

            # 2. Retry succeeds without re-deducting stock
            with patch('delivery.services.nimbuspost_client.requests.request', return_value=ok_ship_resp) as mock_req:
                retry_res = self.client.post(
                    f'/api/delivery/shipments/{shipment.id}/retry-booking/',
                    {},
                    format='json',
                    **self.auth_headers,
                )
            self.assertEqual(retry_res.status_code, status.HTTP_200_OK)
            shipment.refresh_from_db()
            self.item.refresh_from_db()
            self.assertEqual(shipment.awb_number, 'DELHV99887766')
            self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_BOOKED)
            self.assertEqual(self.item.quantity, 8)  # still deducted once only
            self.assertTrue(NimbusAuthToken.objects.filter(provider_email='ops@wonder.sale').exists())

            # Verify NimbusPost payload shape sent
            sent_payload = mock_req.call_args.kwargs['json']
            self.assertEqual(sent_payload['payment_type'], 'prepaid')
            self.assertEqual(sent_payload['pickup']['warehouse_name'], 'Bhopal Plaza')
            self.assertEqual(sent_payload['consignee']['pincode'], '462016')

            # 3. Signed webhook updates status & RTO restores stock
            webhook_body = json.dumps({
                'awb_number': 'DELHV99887766',
                'current_status': 'Out for Delivery',
                'location': 'Bhopal Hub',
            }).encode('utf-8')
            sig = hmac.new(b'wh_secret_123', webhook_body, hashlib.sha256).hexdigest()

            bad_wh = self.client.post(
                '/api/delivery/webhooks/nimbuspost/',
                data=webhook_body,
                content_type='application/json',
                HTTP_X_NIMBUS_SIGNATURE='invalid_sig',
            )
            self.assertEqual(bad_wh.status_code, status.HTTP_401_UNAUTHORIZED)

            ok_wh = self.client.post(
                '/api/delivery/webhooks/nimbuspost/',
                data=webhook_body,
                content_type='application/json',
                HTTP_X_NIMBUS_SIGNATURE=sig,
            )
            self.assertEqual(ok_wh.status_code, status.HTTP_200_OK)
            shipment.refresh_from_db()
            self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_OUT_FOR_DELIVERY)

            # RTO Delivered restores stock
            rto_body = json.dumps({
                'awb_number': 'DELHV99887766',
                'current_status': 'RTO Delivered',
                'location': 'Bhopal Plaza Store',
            }).encode('utf-8')
            rto_sig = hmac.new(b'wh_secret_123', rto_body, hashlib.sha256).hexdigest()
            rto_wh = self.client.post(
                '/api/delivery/webhooks/nimbuspost/',
                data=rto_body,
                content_type='application/json',
                HTTP_X_NIMBUS_SIGNATURE=rto_sig,
            )
            self.assertEqual(rto_wh.status_code, status.HTTP_200_OK)
            self.item.refresh_from_db()
            self.assertEqual(self.item.quantity, 10)
            self.assertTrue(StockMovement.objects.filter(item=self.item, reason=StockMovement.REASON_ONLINE_RETURN).exists())

    def test_rejection_cancels_order_and_restores_stock(self):
        order_res = self._place_test_order(payment_method='COD')
        order = WebsiteOrder.objects.get(tracking_id=order_res['tracking_id'])
        shipment = order.delivery_shipment

        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 8)

        rej_res = self.client.post(
            f'/api/delivery/shipments/{shipment.id}/reject/',
            {'reason': 'Unreachable customer phone'},
            format='json',
            **self.auth_headers,
        )
        self.assertEqual(rej_res.status_code, status.HTTP_200_OK)
        shipment.refresh_from_db()
        order.refresh_from_db()
        self.item.refresh_from_db()

        self.assertEqual(shipment.approval_status, DeliveryShipment.APPROVAL_REJECTED)
        self.assertEqual(shipment.delivery_status, DeliveryShipment.STATUS_CANCELLED)
        self.assertEqual(order.status, 'CANCELLED')
        self.assertEqual(self.item.quantity, 10)

        track_res = self.client.get(f'/api/website/orders/track/{order.tracking_id}/')
        self.assertEqual(track_res.data['status'], 'CANCELLED')
