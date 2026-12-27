use std::{io, sync::Arc};

use clash_verge_media_unlock::{STATUS_FAILED_TLS, check_custom_unlock_item, unlock_client_builder};
use rcgen::{BasicConstraints, CertificateParams, DistinguishedName, DnType, IsCa, Issuer, KeyPair};
use reqwest::Certificate;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::TcpListener,
};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{self, ServerConfig},
};

struct GeneratedTlsBundle {
    ca_pem: String,
    leaf_der: Vec<u8>,
    leaf_key_der: Vec<u8>,
}

fn generate_ca_signed_leaf(san: &str) -> io::Result<GeneratedTlsBundle> {
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).map_err(|e| io::Error::other(e.to_string()))?;
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let mut ca_dn = DistinguishedName::new();
    ca_dn.push(DnType::CommonName, "Clash 3D Test CA");
    ca_params.distinguished_name = ca_dn;
    let ca_key = KeyPair::generate().map_err(|e| io::Error::other(e.to_string()))?;
    let ca_cert = ca_params
        .self_signed(&ca_key)
        .map_err(|e| io::Error::other(e.to_string()))?;
    let issuer = Issuer::from_params(&ca_params, &ca_key);

    let mut leaf_params = CertificateParams::new(vec![san.to_owned()]).map_err(|e| io::Error::other(e.to_string()))?;
    let mut leaf_dn = DistinguishedName::new();
    leaf_dn.push(DnType::CommonName, san);
    leaf_params.distinguished_name = leaf_dn;
    let leaf_key = KeyPair::generate().map_err(|e| io::Error::other(e.to_string()))?;
    let leaf_cert = leaf_params
        .signed_by(&leaf_key, &issuer)
        .map_err(|e| io::Error::other(e.to_string()))?;

    Ok(GeneratedTlsBundle {
        ca_pem: ca_cert.pem(),
        leaf_der: leaf_cert.der().to_vec(),
        leaf_key_der: leaf_key.serialize_der(),
    })
}

async fn spawn_tls_server(leaf_der: Vec<u8>, leaf_key_der: Vec<u8>) -> io::Result<(u16, tokio::task::JoinHandle<()>)> {
    let server_config = ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| io::Error::other(e.to_string()))?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(leaf_der)],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key_der)),
        )
        .map_err(|e| io::Error::other(e.to_string()))?;
    let acceptor = TlsAcceptor::from(Arc::new(server_config));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();

    let handle = tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        let Ok(mut tls_stream) = acceptor.accept(stream).await else {
            return;
        };
        let mut buf = [0u8; 1024];
        let _ = tls_stream.read(&mut buf).await;
        let _ = tls_stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 14\r\nConnection: close\r\n\r\n<html>OK</html>")
            .await;
        let _ = tls_stream.shutdown().await;
    });

    Ok((port, handle))
}

#[tokio::test]
async fn trusted_certificate_and_matching_hostname_succeeds() {
    let bundle = generate_ca_signed_leaf("localhost").expect("generate valid localhost cert");
    let ca_cert = Certificate::from_pem(bundle.ca_pem.as_bytes()).expect("parse test CA PEM");
    let (port, server) = spawn_tls_server(bundle.leaf_der, bundle.leaf_key_der)
        .await
        .expect("start TLS server");

    let client = unlock_client_builder()
        .no_proxy()
        .add_root_certificate(ca_cert)
        .build()
        .expect("build strict TLS client");

    let result = check_custom_unlock_item(&client, "TrustedTLS", &format!("https://localhost:{port}/"))
        .await
        .expect("check should return UnlockItem");
    server.await.expect("join TLS server");

    assert_eq!(result.status, "Web Reachable");
    assert_eq!(result.outcome, clash_verge_media_unlock::ServiceOutcome::WebReachable);
}

#[tokio::test]
async fn untrusted_certificate_fails_as_tls_error_not_region_block() {
    let bundle = generate_ca_signed_leaf("localhost").expect("generate untrusted cert");
    let (port, server) = spawn_tls_server(bundle.leaf_der, bundle.leaf_key_der)
        .await
        .expect("start TLS server");

    // Production builder does NOT trust the ephemeral test CA.
    let client = unlock_client_builder()
        .no_proxy()
        .build()
        .expect("build strict TLS client");

    let result = check_custom_unlock_item(&client, "UntrustedTLS", &format!("https://localhost:{port}/"))
        .await
        .expect("check should return UnlockItem");
    server.await.expect("join TLS server");

    assert_eq!(result.status, STATUS_FAILED_TLS);
    assert_eq!(result.outcome, clash_verge_media_unlock::ServiceOutcome::ErrorTls);
    assert_ne!(result.status, "No");
    assert_ne!(result.status, "Unsupported Country/Region");
}

#[tokio::test]
async fn hostname_mismatch_fails_as_tls_error_even_when_ca_is_trusted() {
    let bundle = generate_ca_signed_leaf("wrong-host.example").expect("generate mismatched-SAN cert");
    let ca_cert = Certificate::from_pem(bundle.ca_pem.as_bytes()).expect("parse test CA PEM");
    let (port, server) = spawn_tls_server(bundle.leaf_der, bundle.leaf_key_der)
        .await
        .expect("start TLS server");

    let client = unlock_client_builder()
        .no_proxy()
        .add_root_certificate(ca_cert)
        .build()
        .expect("build strict TLS client");

    let result = check_custom_unlock_item(&client, "MismatchTLS", &format!("https://localhost:{port}/"))
        .await
        .expect("check should return UnlockItem");
    server.await.expect("join TLS server");

    assert_eq!(result.status, STATUS_FAILED_TLS);
    assert_eq!(result.outcome, clash_verge_media_unlock::ServiceOutcome::ErrorTls);
    assert_ne!(result.status, "Yes");
    assert_ne!(result.status, "No");
}

#[tokio::test]
async fn plain_connection_refusal_with_cert_in_url_is_not_misclassified_as_tls_error() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind ephemeral port");
    let port = listener.local_addr().expect("read port").port();
    drop(listener);

    let client = unlock_client_builder()
        .no_proxy()
        .build()
        .expect("build strict TLS client");

    let result = check_custom_unlock_item(
        &client,
        "ClosedPort",
        &format!("http://127.0.0.1:{port}/certificate/tls"),
    )
    .await
    .expect("check should return UnlockItem");

    assert_eq!(result.status, "Failed (Network Connection)");
    assert_eq!(result.outcome, clash_verge_media_unlock::ServiceOutcome::ErrorNetwork);
}

#[tokio::test]
async fn https_to_http_redirect_downgrade_is_blocked() {
    let bundle = generate_ca_signed_leaf("localhost").expect("generate valid localhost cert");
    let ca_cert = Certificate::from_pem(bundle.ca_pem.as_bytes()).expect("parse test CA PEM");
    let server_config = ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("safe protocols")
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(bundle.leaf_der)],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(bundle.leaf_key_der)),
        )
        .expect("server cert");
    let acceptor = TlsAcceptor::from(Arc::new(server_config));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind TLS port");
    let port = listener.local_addr().expect("read port").port();

    let server = tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        let Ok(mut tls_stream) = acceptor.accept(stream).await else {
            return;
        };
        let mut buf = [0u8; 1024];
        let _ = tls_stream.read(&mut buf).await;
        let _ = tls_stream
            .write_all(
                b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/downgraded\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await;
        let _ = tls_stream.shutdown().await;
    });

    let client = unlock_client_builder()
        .no_proxy()
        .add_root_certificate(ca_cert)
        .build()
        .expect("build strict TLS client");

    let result = check_custom_unlock_item(&client, "DowngradeTLS", &format!("https://localhost:{port}/"))
        .await
        .expect("check should return UnlockItem");
    server.await.expect("join TLS server");

    assert_eq!(result.outcome, clash_verge_media_unlock::ServiceOutcome::ErrorNetwork);
    assert!(
        result
            .evidence_detail
            .as_deref()
            .is_some_and(|detail| detail.to_ascii_lowercase().contains("downgrade"))
    );
}
