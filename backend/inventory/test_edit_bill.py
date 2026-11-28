from decimal import Decimal
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework import status

from inventory.models import (
    Store, Category, SubCategory, Item, StockMovement,
    Customer, SaleOrder, SaleOrderItem, OrderPaymentTransaction,
    DailyRegisterShift, SaleOrderEditLog
)
from staff.models import StaffRole, StaffMember
from accounting.services import get_monthly_financial_analysis


class EditPastBillTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(name='Bhopal Main')
        self.cat = Category.objects.create(name='Decor')
        self.sub = SubCategory.objects.create(name='Vases', category=self.cat)

        self.item1 = Item.objects.create(
            uid='1001001',
            name='Flower Vase',
            quantity=20,
            cost_price=Decimal('200.00'),
            selling_price=Decimal('500.00'),
            store=self.store,
            primary_subcategory=self.sub
        )
        StockMovement.objects.create(item=self.item1, change=20, reason=StockMovement.REASON_RESTOCK)

        self.item2 = Item.objects.create(
            uid='1001002',
            name='Tea Mug',
            quantity=30,
            cost_price=Decimal('50.00'),
            selling_price=Decimal('150.00'),
            store=self.store,
            primary_subcategory=self.sub
        )
        StockMovement.objects.create(item=self.item2, change=30, reason=StockMovement.REASON_RESTOCK)

        # Roles
        self.owner_role = StaffRole.objects.create(name='Owner', is_owner=True, can_access_staff=True)
        self.manager_role = StaffRole.objects.create(name='Store Manager', is_owner=False, can_access_staff=True)
        self.cashier_role = StaffRole.objects.create(name='Cashier', is_owner=False, can_access_staff=False)

        self.owner = StaffMember.objects.create(
            staff_id='OWN01', name='Admin Owner', role=self.owner_role, store=self.store, phone='9999900001'
        )
        self.owner.set_password('pass123')
        self.owner.save()

        self.manager = StaffMember.objects.create(
            staff_id='MGR01', name='Floor Manager', role=self.manager_role, store=self.store, phone='9999900002'
        )
        self.manager.set_password('pass123')
        self.manager.save()

        self.cashier = StaffMember.objects.create(
            staff_id='CSH01', name='Floor Cashier', role=self.cashier_role, store=self.store, phone='9999900003'
        )
        self.cashier.set_password('pass123')
        self.cashier.save()

        self.customer = Customer.objects.create(
            name='Rohan Verma', phone='9876543210', store=self.store,
            total_spent=Decimal('1000.00'), total_purchases_count=1
        )

        # Closed shift containing this past bill
        t0 = timezone.now() - timezone.timedelta(hours=5)
        t1 = timezone.now() - timezone.timedelta(hours=1)
        self.shift = DailyRegisterShift.objects.create(
            store=self.store, cashier=self.cashier, cashier_name=self.cashier.name,
            opening_cash=Decimal('1000.00'),
            closing_cash_counted=Decimal('2000.00'),
            cash_sales_amount=Decimal('1000.00'),
            expected_cash=Decimal('2000.00'),
            cash_difference=Decimal('0.00'),
            status=DailyRegisterShift.STATUS_CLOSED,
            opened_at=t0,
            closed_at=t1,
        )

        # Create bill inside that closed shift (2 x Vase @ 500 = 1000 paid Cash)
        self.orig_created_at = t0 + timezone.timedelta(hours=1)
        self.order = SaleOrder.objects.create(
            invoice_number='INV-20261128-0001',
            store=self.store,
            cashier=self.cashier,
            cashier_name=self.cashier.name,
            customer=self.customer,
            customer_name=self.customer.name,
            customer_phone=self.customer.phone,
            subtotal=Decimal('1000.00'),
            total_amount=Decimal('1000.00'),
            payment_method=SaleOrder.PAYMENT_CASH,
            amount_paid=Decimal('1000.00'),
            balance_due=Decimal('0.00'),
            is_fully_paid=True,
            status=SaleOrder.STATUS_COMPLETED,
            register_shift=self.shift,
            created_at=self.orig_created_at,
        )
        self.order_item1 = SaleOrderItem.objects.create(
            sale_order=self.order,
            item=self.item1,
            item_name=self.item1.name,
            item_uid=self.item1.uid,
            unit_cost_price=self.item1.cost_price,
            unit_selling_price=Decimal('500.00'),
            quantity=2,
            total_price=Decimal('1000.00'),
        )
        StockMovement.objects.create(item=self.item1, change=-2, reason=StockMovement.REASON_SALE)
        self.item1.quantity = 18
        self.item1.save()

        OrderPaymentTransaction.objects.create(
            order=self.order, store=self.store, amount=Decimal('1000.00'),
            payment_method='cash', collected_by=self.cashier, collected_by_name=self.cashier.name,
            notes=f'Initial Payment on Checkout #{self.order.invoice_number}'
        )

    def test_only_admin_owner_can_edit_past_bill(self):
        url = f'/api/inventory/sales/{self.order.id}/edit-bill/'
        payload = {'payment_method': 'upi', 'reason': 'Testing unauthorized'}

        # Cashier blocked
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.cashier.session_token}')
        self.assertEqual(self.client.patch(url, payload, format='json').status_code, status.HTTP_403_FORBIDDEN)

        # Non-admin Manager blocked
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.manager.session_token}')
        self.assertEqual(self.client.patch(url, payload, format='json').status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_edit_creates_new_log_entry_keeps_original_intact_and_syncs_system(self):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.owner.session_token}')
        url = f'/api/inventory/sales/{self.order.id}/edit-bill/'

        # Change item1 qty 2 -> 1, add 2 x item2 (150 each = 300), total = 500 + 300 = 800
        # Switch payment mode to Split: Cash 300, UPI 500
        # Update customer name/phone
        payload = {
            'customer_phone': '9123456789',
            'customer_name': 'Priya Sharma',
            'payment_method': 'split',
            'split_cash_amount': '300.00',
            'split_upi_amount': '500.00',
            'discount_amount': '0.00',
            'tax_amount': '0.00',
            'reason': 'TKT-202611-0001: Customer exchanged 1 vase for 2 mugs and paid split',
            'items': [
                {
                    'id': self.order_item1.id,
                    'item': self.item1.id,
                    'quantity': 1,
                    'unit_selling_price': '500.00',
                },
                {
                    'item': self.item2.id,
                    'quantity': 2,
                    'unit_selling_price': '150.00',
                },
            ],
        }
        res = self.client.patch(url, payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)

        # 1. Verify ORIGINAL bill stays completely intact in place & unchanged!
        self.order.refresh_from_db()
        self.assertEqual(self.order.invoice_number, 'INV-20261128-0001')
        self.assertEqual(self.order.total_amount, Decimal('1000.00'))
        self.assertEqual(self.order.payment_method, 'cash')
        self.assertEqual(self.order.customer_phone, '9876543210')
        self.assertEqual(self.order.created_at, self.orig_created_at)
        self.assertEqual(self.order.is_edited_bill, False)
        self.assertEqual(self.order.is_superseded, True)
        self.assertIsNotNone(self.order.superseded_by)

        # 2. Verify NEW edited bill entry exists with fresh timestamp & changes
        new_order = self.order.superseded_by
        self.assertEqual(new_order.invoice_number, 'INV-20261128-0001-E1')
        self.assertTrue(new_order.is_edited_bill)
        self.assertFalse(new_order.is_superseded)
        self.assertEqual(new_order.edited_from, self.order)
        self.assertEqual(new_order.edited_from_invoice, 'INV-20261128-0001')
        self.assertGreater(new_order.created_at, self.orig_created_at)
        self.assertEqual(new_order.total_amount, Decimal('800.00'))
        self.assertEqual(new_order.payment_method, 'split')
        self.assertEqual(new_order.split_cash_amount, Decimal('300.00'))
        self.assertEqual(new_order.split_upi_amount, Decimal('500.00'))
        self.assertEqual(new_order.customer_phone, '9123456789')
        self.assertEqual(new_order.customer_name, 'Priya Sharma')
        self.assertEqual(new_order.cashier_name, self.cashier.name)

        # Cannot fork-edit already superseded original order again
        dup_res = self.client.patch(url, {'payment_method': 'upi', 'reason': 'fork'}, format='json')
        self.assertEqual(dup_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 3. Verify Inventory stock synced (item1: 18 + 1 = 19; item2: 30 - 2 = 28)
        self.item1.refresh_from_db()
        self.item2.refresh_from_db()
        self.assertEqual(self.item1.quantity, 19)
        self.assertEqual(self.item2.quantity, 28)

        # 4. Verify Customers synced cleanly (zero double counting)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.total_spent, Decimal('0.00'))
        self.assertEqual(self.customer.total_purchases_count, 0)
        new_cust = Customer.objects.get(phone='9123456789')
        self.assertEqual(new_cust.total_spent, Decimal('800.00'))
        self.assertEqual(new_cust.total_purchases_count, 1)

        # 5. Verify Closed Register Shift cash recalculated (only 300 cash from new_order)
        self.shift.refresh_from_db()
        self.assertEqual(self.shift.cash_sales_amount, Decimal('300.00'))
        self.assertEqual(self.shift.expected_cash, Decimal('1300.00'))

        # 6. Verify OrderPaymentTransaction split entries on new_order
        txs = list(new_order.payments.all())
        self.assertEqual(len(txs), 2)
        self.assertEqual({t.payment_method: t.amount for t in txs}, {'cash': Decimal('300.00'), 'upi': Decimal('500.00')})

        # 7. Verify immutable SaleOrderEditLog recorded on new_order
        logs = SaleOrderEditLog.objects.filter(sale_order=new_order)
        self.assertEqual(logs.count(), 1)
        log = logs.first()
        self.assertEqual(log.edited_by, self.owner)
        self.assertEqual(log.changes_summary['total_amount'], {'from': '1000.00', 'to': '800.00'})

        # 8. Verify Accounting Financial Analysis counts ONLY active edited entry (no double count!)
        fin = get_monthly_financial_analysis(store_id=self.store.id)
        self.assertEqual(float(fin['summary']['total_revenue']), 800.0)
        self.assertEqual(float(fin['summary']['total_upi_inflows']), 500.0)
        self.assertEqual(float(fin['summary']['total_cash_inflows']), 300.0)

    def test_guard_blocks_editing_return_order(self):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.owner.session_token}')
        ret_order = SaleOrder.objects.create(
            invoice_number='RET-20261128-0001',
            store=self.store,
            customer_phone='9876543210',
            subtotal=Decimal('500.00'),
            total_amount=Decimal('500.00'),
            status=SaleOrder.STATUS_REFUNDED,
            return_reference=self.order.invoice_number,
        )
        res = self.client.patch(
            f'/api/inventory/sales/{ret_order.id}/edit-bill/',
            {'payment_method': 'upi', 'reason': 'attempt'},
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
