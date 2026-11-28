from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework import status
from django.utils import timezone
from staff.models import StaffRole, StaffMember, SupportTicket, SupportTicketLog
from inventory.models import Store


class SupportTicketTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(name='Test Store Bhopal')

        # Owner Role & Member
        self.owner_role = StaffRole.objects.create(
            name='Owner',
            is_owner=True,
            can_access_staff=True
        )
        self.owner = StaffMember.objects.create(
            staff_id='OWNER01',
            name='Test Owner',
            role=self.owner_role,
            store=self.store,
            phone='9876543210'
        )
        self.owner.set_password('pass123')
        self.owner.save()

        # Manager Role & Member
        self.manager_role = StaffRole.objects.create(
            name='Store Manager',
            is_owner=False,
            can_access_staff=True
        )
        self.manager = StaffMember.objects.create(
            staff_id='MGR01',
            name='Test Manager',
            role=self.manager_role,
            store=self.store,
            phone='9876543211'
        )
        self.manager.set_password('pass123')
        self.manager.save()

        # Cashier Role & Member (Regular employee)
        self.cashier_role = StaffRole.objects.create(
            name='Cashier',
            is_owner=False,
            can_access_staff=False
        )
        self.cashier = StaffMember.objects.create(
            staff_id='CSH01',
            name='Test Cashier',
            role=self.cashier_role,
            store=self.store,
            phone='9876543212'
        )
        self.cashier.set_password('pass123')
        self.cashier.save()

    def test_regular_employee_can_create_ticket_with_past_bill_edit(self):
        # Authenticate cashier
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.cashier.session_token}")

        payload = {
            'nature': 'past_bill_edit',
            'issue_type': 'Wrong Payment Mode (Cash/UPI/Card)',
            'subject': 'Bill #1042 tender mismatch',
            'description': 'Customer paid ₹1500 via UPI QR but cashier billed as Cash.',
            'priority': 'high'
        }
        res = self.client.post('/api/staff/tickets/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['nature'], 'past_bill_edit')
        self.assertEqual(res.data['status'], 'pending')
        self.assertTrue(res.data['ticket_number'].startswith('TKT-'))

        # Verify audit log was created
        ticket = SupportTicket.objects.get(pk=res.data['id'])
        self.assertEqual(ticket.logs.count(), 1)
        log = ticket.logs.first()
        self.assertEqual(log.action, SupportTicketLog.ACTION_CREATED)
        self.assertEqual(log.actor, self.cashier)

    def test_manager_owner_cannot_create_ticket(self):
        # Authenticate owner
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.owner.session_token}")
        payload = {
            'nature': 'operational',
            'issue_type': 'Process Blockage',
            'description': 'Owner trying to create ticket.',
        }
        res = self.client.post('/api/staff/tickets/', payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_ticket_lifecycle_approve_ongoing_resolve_with_logs(self):
        # 1. Cashier creates ticket
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.cashier.session_token}")
        create_res = self.client.post('/api/staff/tickets/', {
            'nature': 'past_bill_edit',
            'issue_type': 'Incorrect Discount / Price',
            'description': '10% promotional coupon missed on receipt #2099',
        }, format='json')
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        tkt_id = create_res.data['id']

        # 2. Regular employee cannot approve
        approve_fail = self.client.post(f'/api/staff/tickets/{tkt_id}/approve/', {'note': 'trying'}, format='json')
        self.assertEqual(approve_fail.status_code, status.HTTP_403_FORBIDDEN)

        # 3. Manager approves ticket -> becomes on-going
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.manager.session_token}")
        approve_res = self.client.post(f'/api/staff/tickets/{tkt_id}/approve/', {
            'note': 'Approved. Checking POS ledger.'
        }, format='json')
        self.assertEqual(approve_res.status_code, status.HTTP_200_OK)
        self.assertEqual(approve_res.data['status'], 'ongoing')

        # Verify state is on-going
        ticket = SupportTicket.objects.get(pk=tkt_id)
        self.assertEqual(ticket.status, SupportTicket.STATUS_ONGOING)
        self.assertEqual(ticket.reviewed_by, self.manager)

        # 4. Cannot resolve without note
        res_fail = self.client.post(f'/api/staff/tickets/{tkt_id}/resolve/', {'note': ''}, format='json')
        self.assertEqual(res_fail.status_code, status.HTTP_400_BAD_REQUEST)

        # 5. Resolve ticket with mandatory note -> resolved
        resolve_res = self.client.post(f'/api/staff/tickets/{tkt_id}/resolve/', {
            'note': 'Bill credit adjustment processed in Accounts ledger.'
        }, format='json')
        self.assertEqual(resolve_res.status_code, status.HTTP_200_OK)
        self.assertEqual(resolve_res.data['status'], 'resolved')

        ticket.refresh_from_db()
        self.assertEqual(ticket.status, SupportTicket.STATUS_RESOLVED)
        self.assertEqual(ticket.resolved_by, self.manager)

        # Verify full immutable audit log (created -> approved -> resolved)
        logs = ticket.logs.all().order_by('created_at')
        self.assertEqual(logs.count(), 3)
        self.assertEqual(logs[0].action, 'created')
        self.assertEqual(logs[1].action, 'approved')
        self.assertEqual(logs[2].action, 'resolved')

    def test_rejection_requires_mandatory_note(self):
        # Cashier creates ticket
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.cashier.session_token}")
        create_res = self.client.post('/api/staff/tickets/', {
            'nature': 'other',
            'issue_type': 'Special Permission',
            'description': 'Requesting unverified refund',
        }, format='json')
        tkt_id = create_res.data['id']

        # Owner attempts reject without note -> 400
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {self.owner.session_token}")
        rej_fail = self.client.post(f'/api/staff/tickets/{tkt_id}/reject/', {'note': ''}, format='json')
        self.assertEqual(rej_fail.status_code, status.HTTP_400_BAD_REQUEST)

        # Owner rejects with note -> 200 OK
        rej_ok = self.client.post(f'/api/staff/tickets/{tkt_id}/reject/', {
            'note': 'Rejected: refund request does not meet customer return policy threshold.'
        }, format='json')
        self.assertEqual(rej_ok.status_code, status.HTTP_200_OK)
        self.assertEqual(rej_ok.data['status'], 'rejected')
