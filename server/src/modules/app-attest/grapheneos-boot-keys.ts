/**
 * Verified boot key fingerprints of GrapheneOS's official releases, from
 * https://grapheneos.org/articles/attestation-compatibility-guide, read on 2026-12-21. A locked
 * phone reports one only while it boots a build GrapheneOS signed. New Pixel models add keys there.
 */
export const GRAPHENEOS_VERIFIED_BOOT_KEYS: readonly string[] = [
  'a9c30aad5ed07dbc8b0b0d2acba0285c511bdc86830ab78d49334fcfd15ad43a', // Pixel 11 Pro Fold
  '304c28314919ed32bf0aaccbe20b1c4ab88f5a46b3585ee09825946c8e74ef24', // Pixel 11 Pro XL
  '56593d128a1b547b22f325ac8c032cfc14defaaf60d27d5fcf002496a8e80d14', // Pixel 11 Pro
  '3d107a0d540a4bc50c2f20835138d00b7e9738ad29b09c95d9a26f18e8a8aeb1', // Pixel 11
  'd8f879d10419eddc9fcda6280718be763f6bf12299e1f72df3ea8ad8a8eb7f80', // Pixel 10a
  '55a2d44103e56d5ec65496399c417987ba77730e6488fc60ba058d09fc3caee3', // Pixel 10 Pro Fold
  '141d7fc32af7958a416f2661b37cf6f27bfb376fb5ce616aeaa27a82c7a04f74', // Pixel 10 Pro XL
  '4e8ee8f717754052198ca6d2d3aaa232e2461b4293c0d6f297e519cc778de093', // Pixel 10 Pro
  '3f7415ea26f5df5b14ea6d153256071a7a1af9ce7b0970b7311cc463c7ea02c7', // Pixel 10
  '0508de44ee00bfb49ece32c418af1896391abde0f05b64f41bc9a2dfb589445b', // Pixel 9a
  'af4d2c6e62be0fec54f0271b9776ff061dd8392d9f51cf6ab1551d346679e24c', // Pixel 9 Pro Fold
  '55d3c2323db91bb91f20d38d015e85112d038f6b6b5738fe352c1a80dba57023', // Pixel 9 Pro XL
  'f729cab861da1b83fdfab402fc9480758f2ae78ee0b61c1f2137dd1ab7076e86', // Pixel 9 Pro
  '9e6a8f3e0d761a780179f93acd5721ba1ab7c8c537c7761073c0a754b0e932de', // Pixel 9
  '096b8bd6d44527a24ac1564b308839f67e78202185cbff9cfdcb10e63250bc5e', // Pixel 8a
  '896db2d09d84e1d6bb747002b8a114950b946e5825772a9d48ba7eb01d118c1c', // Pixel 8 Pro
  'cd7479653aa88208f9f03034810ef9b7b0af8a9d41e2000e458ac403a2acb233', // Pixel 8
  'ee0c9dfef6f55a878538b0dbf7e78e3bc3f1a13c8c44839b095fe26dd5fe2842', // Pixel Fold
  '94df136e6c6aa08dc26580af46f36419b5f9baf46039db076f5295b91aaff230', // Pixel Tablet
  '508d75dea10c5cbc3e7632260fc0b59f6055a8a49dd84e693b6d8899edbb01e4', // Pixel 7a
  'bc1c0dd95664604382bb888412026422742eb333071ea0b2d19036217d49182f', // Pixel 7 Pro
  '3efe5392be3ac38afb894d13de639e521675e62571a8a9b3ef9fc8c44fd17fa1', // Pixel 7
  '08c860350a9600692d10c8512f7b8e80707757468e8fbfeea2a870c0a83d6031', // Pixel 6a
  '439b76524d94c40652ce1bf0d8243773c634d2f99ba3160d8d02aa5e29ff925c', // Pixel 6 Pro
  'f0a890375d1405e62ebfd87e8d3f475f948ef031bbf9ddd516d5f600a23677e8', // Pixel 6
];
