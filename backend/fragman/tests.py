from decimal import Decimal
from django.test import TestCase
from rest_framework.test import APIClient

from staff.models import StaffRole, StaffMember
from inventory.models import Store, SaleOrder
from .models import (
    FragmanRawMaterial,
    FragmanProductionBatch,
    FragmanSaleOrder,
)


class FragmanSuiteTestCase(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(
            name='Bhopal Plaza',
            gst_number='23ANGPK5446D2Z8',
            phone='9755004996',
            address='Bhopal Plaza, Bhopal',
        )
        self.owner_role = StaffRole.objects.create(
            name='Owner',
            is_owner=True,
            allowed_modules=['fragman', 'inventory', 'billing'],
        )
        self.no_fragman_role = StaffRole.objects.create(
            name='Cashier Only',
            is_owner=False,
            allowed_modules=['billing'],
        )
        self.owner = StaffMember.objects.create(
            staff_id='OWNER01',
            name='Owner User',
            role=self.owner_role,
            store=self.store,
            is_active=True,
        )
        self.owner.set_password('StrongPass#1234')
        self.owner.session_token = 'tok_owner_01'
        self.owner.save()

        self.restricted_staff = StaffMember.objects.create(
            staff_id='CASH01',
            name='Restricted Cashier',
            role=self.no_fragman_role,
            store=self.store,
            is_active=True,
        )
        self.restricted_staff.set_password('StrongPass#1234')
        self.restricted_staff.session_token = 'tok_cash_01'
        self.restricted_staff.save()

    def _auth_owner(self):
        self.client.credentials(
            HTTP_X_STAFF_ID=self.owner.staff_id,
            HTTP_X_SESSION_TOKEN=self.owner.session_token,
        )

    def test_rbac_blocks_staff_without_fragman_module(self):
        self.client.credentials(
            HTTP_X_STAFF_ID=self.restricted_staff.staff_id,
            HTTP_X_SESSION_TOKEN=self.restricted_staff.session_token,
        )
        res = self.client.get('/api/fragman/raw-materials/')
        self.assertEqual(res.status_code, 403)

    def test_bulk_ml_batch_and_pos_bottle_size_workflow(self):
        self._auth_owner()

        # 1. Add Oils & Alcohol
        oil_id = self.client.post('/api/fragman/raw-materials/', {
            'name': 'Oil 1',
            'material_type': 'oil',
            'unit': 'ml',
            'stock_qty': '500.000',
            'cost_per_unit': '10.0000',
        }, format='json').data['id']

        alc_id = self.client.post('/api/fragman/raw-materials/', {
            'name': 'Perfumer Alcohol',
            'material_type': 'alcohol',
            'unit': 'ml',
            'stock_qty': '1000.000',
            'cost_per_unit': '1.0000',
        }, format='json').data['id']

        # 2. Create IceFresh preset with custom discounted bottle prices (50ml: 300, 100ml: 500)
        preset_res = self.client.post('/api/fragman/presets/', {
            'name': 'IceFresh',
            'concentration_label': 'EDP',
            'ingredients': [
                {'raw_material': oil_id, 'percentage': '15.00'},
                {'raw_material': alc_id, 'percentage': '85.00'},
            ],
            'bottle_prices': [
                {'bottle_size_ml': '10.00', 'selling_price': '100.00'},
                {'bottle_size_ml': '50.00', 'selling_price': '300.00'},
                {'bottle_size_ml': '100.00', 'selling_price': '500.00'},
            ],
        }, format='json')
        self.assertEqual(preset_res.status_code, 201)
        preset_id = preset_res.data['id']

        # 3. Blend 500 ml bulk batch (deducts 75ml Oil 1 + 425ml Alcohol)
        batch_res = self.client.post(f'/api/fragman/presets/{preset_id}/produce/', {
            'volume_ml': '500',
            'location': 'store',
        }, format='json')
        self.assertEqual(batch_res.status_code, 201)
        batch_id = batch_res.data['id']
        self.assertEqual(Decimal(batch_res.data['volume_remaining_ml']), Decimal('500.000'))
        self.assertEqual(FragmanRawMaterial.objects.get(id=oil_id).stock_qty, Decimal('425.000'))
        self.assertEqual(FragmanRawMaterial.objects.get(id=alc_id).stock_qty, Decimal('575.000'))

        # 4. POS Checkout: choose bottle sizes at billing (2 x 50ml = 100ml, 1 x 100ml = 100ml)
        checkout_res = self.client.post('/api/fragman/sales/checkout/', {
            'customer_phone': '9876543210',
            'customer_name': 'Aarav',
            'payment_method': 'upi',
            'items': [
                {'preset_id': preset_id, 'batch_id': batch_id, 'bottle_size_ml': '50', 'quantity': 2, 'unit_selling_price': '300.00'},
                {'preset_id': preset_id, 'batch_id': batch_id, 'bottle_size_ml': '100', 'quantity': 1, 'unit_selling_price': '500.00'},
            ],
        }, format='json')
        self.assertEqual(checkout_res.status_code, 201)
        self.assertEqual(Decimal(checkout_res.data['total_amount']), Decimal('1100.00'))
        self.assertEqual(FragmanProductionBatch.objects.get(id=batch_id).volume_remaining_ml, Decimal('300.000'))
        self.assertEqual(SaleOrder.objects.count(), 0)
        self.assertEqual(FragmanSaleOrder.objects.count(), 1)

        # 5. Accounts & Finance drilldown ranks 50ml (2) > 100ml (1)
        fa_res = self.client.get('/api/fragman/financial-analysis/?all_time=true')
        self.assertEqual(fa_res.status_code, 200)
        perfumes = fa_res.data['perfumes_ranking']
        self.assertEqual(perfumes[0]['perfume_name'], 'IceFresh')
        self.assertEqual(perfumes[0]['bottle_sizes'][0]['size_label'], '50ml')
        self.assertEqual(perfumes[0]['bottle_sizes'][0]['units_sold'], 2)
        self.assertEqual(perfumes[0]['bottle_sizes'][1]['size_label'], '100ml')
        self.assertEqual(perfumes[0]['bottle_sizes'][1]['units_sold'], 1)

        # 6. Admin-only Edit Past Sale + Audit Logs
        order_id = checkout_res.data['id']
        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok_cash_01')
        self.assertEqual(
            self.client.post(f'/api/fragman/sales/{order_id}/edit-bill/', {
                'reason': 'Unauthorized test',
                'items': [
                    {'preset_id': preset_id, 'batch_id': batch_id, 'bottle_size_ml': '50', 'quantity': 1, 'unit_selling_price': '300.00'},
                ],
            }, format='json').status_code,
            403,
        )
        self.assertEqual(self.client.get('/api/fragman/sales/edit-logs/').status_code, 403)

        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok_owner_01')
        edit_res = self.client.post(f'/api/fragman/sales/{order_id}/edit-bill/', {
            'customer_name': 'Aarav Updated',
            'payment_method': 'cash',
            'reason': 'Customer upgraded second bottle',
            'items': [
                {'preset_id': preset_id, 'batch_id': batch_id, 'bottle_size_ml': '50', 'quantity': 1, 'unit_selling_price': '300.00'},
                {'preset_id': preset_id, 'batch_id': batch_id, 'bottle_size_ml': '100', 'quantity': 2, 'unit_selling_price': '500.00'},
            ],
        }, format='json')
        self.assertEqual(edit_res.status_code, 200)
        self.assertEqual(Decimal(edit_res.data['total_amount']), Decimal('1300.00'))
        self.assertTrue(edit_res.data['is_edited_bill'])
        self.assertTrue(FragmanSaleOrder.objects.get(id=order_id).is_superseded)
        self.assertEqual(FragmanProductionBatch.objects.get(id=batch_id).volume_remaining_ml, Decimal('250.000'))

        # Financial analysis updates to amended bill (1300.00) and new bottle ranking (100ml: 2, 50ml: 1)
        fa_after = self.client.get('/api/fragman/financial-analysis/?all_time=true')
        self.assertEqual(fa_after.status_code, 200)
        self.assertEqual(Decimal(str(fa_after.data['summary']['net_sales'])), Decimal('1300.00'))
        perfumes_after = fa_after.data['perfumes_ranking']
        self.assertEqual(perfumes_after[0]['bottle_sizes'][0]['size_label'], '100ml')
        self.assertEqual(perfumes_after[0]['bottle_sizes'][0]['units_sold'], 2)

        logs_res = self.client.get('/api/fragman/sales/edit-logs/')
        self.assertEqual(logs_res.status_code, 200)
        self.assertEqual(len(logs_res.data), 1)
        self.assertEqual(logs_res.data[0]['reason'], 'Customer upgraded second bottle')

        # 7. Cancel/void an amended bill even after its batch & preset are deleted
        edited_id = edit_res.data['id']
        self.assertEqual(self.client.delete(f'/api/fragman/batches/{batch_id}/').status_code, 204)
        self.assertEqual(self.client.delete(f'/api/fragman/presets/{preset_id}/').status_code, 204)
        cancel_res = self.client.post(f'/api/fragman/sales/{edited_id}/edit-bill/', {
            'status': 'cancelled',
            'reason': 'Remove test bill after preset deleted',
            'items': [
                {'preset_id': None, 'bottle_size_ml': '50', 'quantity': 1, 'unit_selling_price': '300.00', 'item_name': 'IceFresh 50ml'},
            ],
        }, format='json')
        self.assertEqual(cancel_res.status_code, 200)
        self.assertEqual(cancel_res.data['status'], 'cancelled')
        fa_cancelled = self.client.get('/api/fragman/financial-analysis/?all_time=true')
        self.assertEqual(Decimal(str(fa_cancelled.data['summary']['net_sales'])), Decimal('0.00'))

        # 8. Permanently delete past bill, counter payout, & operating expense -> Accounts & Finance reflects deletions
        cancelled_id = cancel_res.data['id']
        exp_res = self.client.post('/api/fragman/operating-expenses/', {
            'category': 'packaging',
            'title': 'Test Bottle Expense',
            'amount': '500.00',
            'expense_date': '2026-12-18',
        }, format='json')
        self.assertEqual(exp_res.status_code, 201)
        payout_res = self.client.post('/api/fragman/counter-payouts/', {
            'paid_to': 'Courier Test',
            'category': 'daily_expense',
            'amount': '200.00',
            'payment_method': 'cash',
        }, format='json')
        self.assertEqual(payout_res.status_code, 201)

        # Non-admin blocked from deleting sale or payout
        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok_cash_01')
        self.assertEqual(self.client.delete(f'/api/fragman/sales/{cancelled_id}/').status_code, 403)
        self.assertEqual(self.client.delete(f"/api/fragman/counter-payouts/{payout_res.data['id']}/").status_code, 403)

        # Owner deletes them cleanly and Accounts & Finance zeroes out
        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok_owner_01')
        self.assertEqual(self.client.delete(f'/api/fragman/sales/{cancelled_id}/').status_code, 204)
        self.assertEqual(self.client.delete(f"/api/fragman/operating-expenses/{exp_res.data['id']}/").status_code, 204)
        self.assertEqual(self.client.delete(f"/api/fragman/counter-payouts/{payout_res.data['id']}/").status_code, 204)

        fa_clean = self.client.get('/api/fragman/financial-analysis/?all_time=true')
        self.assertEqual(Decimal(str(fa_clean.data['summary']['net_sales'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(fa_clean.data['summary']['operating_expenses'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(fa_clean.data['summary']['counter_payouts'])), Decimal('0.00'))
        self.assertEqual(Decimal(str(fa_clean.data['summary']['net_profit'])), Decimal('0.00'))
        self.assertEqual(len(fa_clean.data['perfumes_ranking']), 0)
        ledger_clean = self.client.get('/api/fragman/sales/ledger-summary/')
        self.assertEqual(ledger_clean.data['count'], 0)
        self.assertEqual(ledger_clean.data['gross_sales'], 0.0)
