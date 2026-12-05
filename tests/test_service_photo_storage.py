"""Storage boundary tests with an in-memory stand-in for the private R2 buckets."""
import hashlib
import io
import unittest
from unittest.mock import patch

from harvest import core, service_photos


class StorageError(Exception):
    def __init__(self, code):
        self.response = {'Error': {'Code': code}}


class MemoryR2:
    def __init__(self):
        self.objects = {}

    def put_object(self, *, Bucket, Key, Body, ContentType):
        self.objects[Bucket, Key] = Body

    def get_object(self, *, Bucket, Key):
        try:
            return {'Body': io.BytesIO(self.objects[Bucket, Key])}
        except KeyError:
            raise StorageError('NoSuchKey') from None


class ServicePhotoStorage(unittest.TestCase):
    def setUp(self):
        self.env = {
            'R2_BUCKET': 'daily',
            'PURCHASE_R2_BUCKET': 'receipts',
            'MAINTENANCE_R2_BUCKET': 'evidence',
            'MAINTENANCE_BACKUP_R2_BUCKET': 'evidence-copy',
            'R2_ACCESS_KEY_ID': 'fake-id',
            'R2_SECRET_ACCESS_KEY': 'fake-secret',
            'R2_ENDPOINT_URL': 'https://unused.test',
        }
        self.r2 = MemoryR2()
        self.enterContext(patch.object(service_photos.backup, 'client_from_env', return_value=self.r2))
        self.store = service_photos.Store('unused', env=self.env)
        self.photo = b'work evidence'
        self.digest = hashlib.sha256(self.photo).hexdigest()

    def test_primary_replica_integrity_and_unavailable_store(self):
        self.store.write(self.digest, self.photo, 'image/jpeg')
        source_key = ('evidence', self.store.key(self.digest))
        self.assertEqual(self.r2.objects, {source_key: self.photo})
        replica = service_photos.Store('unused', replica=True, env=self.env)
        with self.assertRaises(service_photos.PhotoMissing):
            replica.read(self.digest)
        with self.assertRaises(service_photos.PhotoCorrupt):
            self.store.write(self.digest, b'wrong', 'image/jpeg')
        self.assertEqual(self.r2.objects[source_key], self.photo)
        self.r2.objects[source_key] = b'corrupt'
        with self.assertRaises(service_photos.PhotoCorrupt):
            self.store.read(self.digest)
        with patch.object(self.r2, 'get_object', side_effect=StorageError('AccessDenied')):
            with self.assertRaises(core.RuleError) as error:
                self.store.read(self.digest)
            self.assertNotIsInstance(error.exception, service_photos.PhotoMissing)

    def test_bucket_collisions_and_partial_render_setup_fail_closed(self):
        for key, value in [
                ('MAINTENANCE_R2_BUCKET', 'daily'),
                ('MAINTENANCE_R2_BUCKET', 'receipts'),
                ('MAINTENANCE_BACKUP_R2_BUCKET', 'evidence'),
                ('MAINTENANCE_BACKUP_R2_BUCKET', ''),
                ('R2_SECRET_ACCESS_KEY', '')]:
            with self.subTest(key=key, value=value), self.assertRaises(core.RuleError):
                service_photos.Store('unused', env={**self.env, key: value})
        with self.assertRaises(core.RuleError):
            service_photos.Store('unused', env={'RENDER': 'true'})
