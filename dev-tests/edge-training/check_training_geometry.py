"""Validate the training signal against known component/hole counts."""
import torch
from train_candidates import euler_expectation
torch.set_num_threads(2)

masks = torch.zeros(4, 1, 16, 16)
masks[0, 0, 2:6, 2:6] = 1
masks[0, 0, 9:13, 9:13] = 1  # two components: Euler 2
masks[1, 0, 2:14, 2:14] = 1
masks[1, 0, 5:11, 5:11] = 0  # one ring: Euler 0
masks[2, 0, 2:14, 2:14] = 1  # filled square: Euler 1
masks[3, 0, 4, 4] = 1
masks[3, 0, 5, 5] = 1  # diagonal pixels: 2 under 4-connectivity
torch.testing.assert_close(euler_expectation(masks), torch.tensor([2., 0., 1., 2.]))
soft = (masks*.8+.1).requires_grad_()
euler_expectation(soft).sum().backward()
assert torch.isfinite(soft.grad).all()
torch.manual_seed(18)
random_mask = torch.rand(2, 1, 8, 8, dtype=torch.float64, requires_grad=True)
p = torch.nn.functional.pad(random_mask, (1, 1, 1, 1))
a, b, c, d = p[:, :, :-1, :-1], p[:, :, :-1, 1:], p[:, :, 1:, :-1], p[:, :, 1:, 1:]
one = a*(1-b)*(1-c)*(1-d) + b*(1-a)*(1-c)*(1-d) + c*(1-a)*(1-b)*(1-d) + d*(1-a)*(1-b)*(1-c)
three = (1-a)*b*c*d + (1-b)*a*c*d + (1-c)*a*b*d + (1-d)*a*b*c
diagonal = a*d*(1-b)*(1-c) + b*c*(1-a)*(1-d)
enumerated = ((one-three+2*diagonal)/4).sum((1, 2, 3))
torch.testing.assert_close(euler_expectation(random_mask), enumerated)
torch.testing.assert_close(torch.autograd.grad(euler_expectation(random_mask).sum(), random_mask)[0],
                           torch.autograd.grad(enumerated.sum(), random_mask)[0])
print('Euler signal verified on disconnected regions, ring, solid square and diagonal pixels; gradients are finite.')
