import unittest
from control_release import candidate_artifact, verified_signer, storage_url, manifest_fields, exact_manifest

class ReleaseTests(unittest.TestCase):
    def test_exact_signer_not_public_key_or_source_stamp(self):
        fingerprint="a"*64
        good="Number of signers: 1\nSigner #1 certificate SHA-256 digest: "+fingerprint+"\n"
        self.assertEqual(verified_signer(good),fingerprint)
        for bad in (good.replace("Number of signers: 1","Number of signers: 2"),
                    good.replace("certificate","public key"),good.replace("#1","#2"),good+good):
            with self.assertRaises(ValueError):
                verified_signer(bad)
    def test_exact_producer_attempt_and_artifact_digest(self):
        sha="a"*40
        run={"id":5,"run_attempt":2}
        job={"name":"android","run_id":5,"head_sha":sha,"status":"completed","conclusion":"success",
             "run_attempt":1,"steps":[{"name":"Retain exact tested unsigned Control APK","conclusion":"success"}]}
        a={"id":7,"name":"fbmn-control-unsigned-"+sha+"-1","expired":False,
           "digest":"sha256:"+"b"*64,"size_in_bytes":200}
        jobs={"jobs":[job],"total_count":1}
        artifacts={"artifacts":[a],"total_count":1}
        self.assertEqual(candidate_artifact(run,jobs,artifacts,sha),a)
        for bad in ({**a,"expired":True},{**a,"digest":"bad"},{**a,"name":a["name"][:-1]+"2"}):
            with self.assertRaises(ValueError):
                candidate_artifact(run,jobs,{"artifacts":[bad],"total_count":1},sha)
        with self.assertRaises(ValueError):
            candidate_artifact(run,{"jobs":[{**job,"head_sha":"b"*40}],"total_count":1},artifacts,sha)
    def test_recovered_manifest_accepts_original_time_only_with_exact_stable_fields(self):
        stable=manifest_fields("0.1.0",1,"a"*64,123,"b"*64)
        original={**stable,"releasedAt":"2026-12-11T00:00:00.000Z"}
        self.assertEqual(exact_manifest(original,stable),original)
        for bad in ({**original,"sha256":"c"*64},{**original,"versionCode":2},
                    {**original,"releasedAt":"invalid"},{**original,"sourceSha":"a"*40}):
            with self.assertRaises(ValueError):
                exact_manifest(bad,stable)

    def test_signed_storage_redirect_never_forwards_token(self):
        self.assertEqual(storage_url("https://storage.example/blob?sig=fixture"),"https://storage.example/blob?sig=fixture")
        for bad in ("http://storage.example/a","https://user@storage.example/a","https://storage.example:444/a"):
            with self.assertRaises(ValueError):
                storage_url(bad)
if __name__=="__main__":
    unittest.main()
