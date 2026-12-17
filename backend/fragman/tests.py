from decimal import Decimal
from django.test import TestCase
from rest_framework.test import APIClient

from staff.models import StaffRole, StaffMember
from inventory.models import Store, SaleOrder
from .models import (
    FragmanStoreConfig,
    FragmanRawMaterial,
    FragmanPerfumePreset,
    FragmanProduct,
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

    def test_raw_material_preset_batch_pos_and_perfume_drilldown(self):
        self._auth_owner()

        # 1. Store config inherits GSTIN initially and is editable
        cfg_res = self.client.get('/api/fragman/store-config/')
        self.assertEqual(cfg_res.status_code, 200)
        self.assertEqual(cfg_res.data['gst_number'], '23ANGPK5446D2Z8')

        patch_cfg = self.client.patch(
            '/api/fragman/store-config/',
            {'tagline': 'LUXURY ATTARS & PERFUMES', 'phone': '9998887776'},
            format='json',
        )
        self.assertEqual(patch_cfg.status_code, 200)
        self.assertEqual(patch_cfg.data['tagline'], 'LUXURY ATTARS & PERFUMES')

        # 2. Add Oils & Alcohol under Raw Materials
        oil_res = self.client.post('/api/fragman/raw-materials/', {
            'name': 'Oil 1',
            'material_type': 'oil',
            'unit': 'ml',
            'stock_qty': '500.000',
            'cost_per_unit': '10.0000',
        }, format='json')
        self.assertEqual(oil_res.status_code, 201)
        oil_id = oil_res.data['id']

        alc_res = self.client.post('/api/fragman/raw-materials/', {
            'name': 'Perfumer Alcohol',
            'material_type': 'alcohol',
            'unit': 'ml',
            'stock_qty': '1000.000',
            'cost_per_unit': '1.0000',
        }, format='json')
        self.assertEqual(alc_res.status_code, 201)
        alc_id = alc_res.data['id']

        # 3. Preset validation rejects != 100%
        bad_preset = self.client.post('/api/fragman/presets/', {
            'name': 'BadFormula',
            'ingredients': [
                {'raw_material': oil_id, 'percentage': '20.00'},
                {'raw_material': alc_id, 'percentage': '70.00'},
            ],
        }, format='json')
        self.assertEqual(bad_preset.status_code, 400)

        # Valid IceFresh preset: 15% Oil 1 + 85% Alcohol
        preset_res = self.client.post('/api/fragman/presets/', {
            'name': 'IceFresh',
            'concentration_label': 'EDP',
            'ingredients': [
                {'raw_material': oil_id, 'percentage': '15.00'},
                {'raw_material': alc_id, 'percentage': '85.00'},
            ],
        }, format='json')
        self.assertEqual(preset_res.status_code, 201)
        preset_id = preset_res.data['id']

        # 4. Create individual bottle SKUs (100ml and 50ml)
        p100 = self.client.post('/api/fragman/products/', {
            'preset': preset_id,
            'name': 'IceFresh 100ml',
            'bottle_size_ml': '100.00',
            'selling_price': '999.00',
        }, format='json').data

        p50 = self.client.post('/api/fragman/products/', {
            'preset': preset_id,
            'name': 'IceFresh 50ml',
            'bottle_size_ml': '50.00',
            'selling_price': '599.00',
        }, format='json').data

        # 5. Produce 1 x 100ml and 2 x 50ml (200ml total => 30ml Oil 1 + 170ml Alcohol)
        prod_res = self.client.post(f'/api/fragman/presets/{preset_id}/produce/', {
            'allocations': [
                {'product_id': p100['id'], 'bottles_count': 1},
                {'product_id': p50['id'], 'bottles_count': 2},
            ],
            'notes': 'Initial test blend',
        }, format='json')
        self.assertEqual(prod_res.status_code, 201)
        self.assertEqual(prod_res.data['created_count'], 2)

        batches = prod_res.data['batches']
        self.assertNotEqual(batches[0]['batch_number'], batches[1]['batch_number'])

        oil_obj = FragmanRawMaterial.objects.get(id=oil_id)
        alc_obj = FragmanRawMaterial.objects.get(id=alc_id)
        self.assertEqual(oil_obj.stock_qty, Decimal('470.000'))
        self.assertEqual(alc_obj.stock_qty, Decimal('830.000'))

        # Verify separate product stock counts
        self.assertEqual(FragmanProduct.objects.get(id=p100['id']).stock_qty, 1)
        self.assertEqual(FragmanProduct.objects.get(id=p50['id']).stock_qty, 2)

        # Toggle 100ml batch to 'storage' and verify overview finished oil ml split
        b100 = next(b for b in batches if b['product'] == p100['id'])
        b50 = next(b for b in batches if b['product'] == p50['id'])
        tog_res = self.client.post(f"/api/fragman/batches/{b100['id']}/toggle-location/", {'location': 'storage'}, format='json')
        self.assertEqual(tog_res.status_code, 200)
        self.assertEqual(tog_res.data['location'], 'storage')

        ov_res = self.client.get('/api/fragman/overview/')
        self.assertEqual(ov_res.status_code, 200)
        self.assertEqual(ov_res.data['finished_oil_ml'], 200.0)
        self.assertEqual(ov_res.data['in_store_ml'], 100.0)
        self.assertEqual(ov_res.data['in_storage_ml'], 100.0)

        # 6. POS Checkout: sell 2 x 50ml and 1 x 100ml using exact batch IDs

        checkout_res = self.client.post('/api/fragman/sales/checkout/', {
            'customer_phone': '9876543210',
            'customer_name': 'Aarav',
            'payment_method': 'upi',
            'items': [
                {'product_id': p50['id'], 'batch_id': b50['id'], 'quantity': 2},
                {'product_id': p100['id'], 'batch_id': b100['id'], 'quantity': 1},
            ],
        }, format='json')
        self.assertEqual(checkout_res.status_code, 201)
        self.assertTrue(checkout_res.data['invoice_number'].startswith('FRG-INV-'))

        # Wondersale SaleOrder table must remain untouched
        self.assertEqual(SaleOrder.objects.count(), 0)
        self.assertEqual(FragmanSaleOrder.objects.count(), 1)
        self.assertEqual(FragmanProductionBatch.objects.get(id=b50['id']).bottles_remaining, 0)
        self.assertEqual(FragmanProduct.objects.get(id=p50['id']).stock_qty, 0)

        # 7. Accounts Financial Analysis: IceFresh drilldown ranks 50ml (2) > 100ml (1)
        fa_res = self.client.get('/api/fragman/financial-analysis/?all_time=true')
        self.assertEqual(fa_res.status_code, 200)
        perfumes = fa_res.data['perfumes_ranking']
        self.assertEqual(len(perfumes), 1)
        self.assertEqual(perfumes[0]['perfume_name'], 'IceFresh')
        self.assertEqual(perfumes[0]['top_bottle_size'], '50ml')
        self.assertEqual(perfumes[0]['bottle_sizes'][0]['size_label'], '50ml')
        self.assertEqual(perfumes[0]['bottle_sizes'][0]['units_sold'], 2)
        self.assertEqual(perfumes[0]['bottle_sizes'][1]['size_label'], '100ml')
        self.assertEqual(perfumes[0]['bottle_sizes'][1]['units_sold'], 1)
